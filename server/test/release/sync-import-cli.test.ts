import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { executeSql, queryRows, SERVER_DIR, TEST_DB_NAME } from '../helpers/database.ts';
import { SYNC_EXCLUDED_TABLES } from '../../app/module/release/lib/sync_pull.ts';

const WRAPPER = path.join(SERVER_DIR, 'scripts', 'sync-import.mjs');
const DB_HOST = process.env.MYSQL_HOST || '127.0.0.1';
const DB_PORT = process.env.MYSQL_PORT || '3306';
const DB_USER = process.env.MYSQL_USER || 'root';
const DB_PASSWORD = process.env.MYSQL_PASSWORD || '123456';

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** 以最小受控环境执行 CLI（显式指向隔离测试库；可用 undefined 删除某个环境变量） */
function runSyncImport(args: string[], envOverrides: Record<string, string | undefined> = {}): CliResult {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_RUNTIME_ENV: 'development',
    MYSQL_HOST: DB_HOST,
    MYSQL_PORT: DB_PORT,
    MYSQL_USER: DB_USER,
    MYSQL_PASSWORD: DB_PASSWORD,
    MYSQL_DATABASE: TEST_DB_NAME,
    ...envOverrides,
  };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
  }
  const res = spawnSync(process.execPath, [WRAPPER, ...args], {
    cwd: SERVER_DIR,
    env,
    encoding: 'utf8',
    timeout: 120_000,
    windowsHide: true,
  });
  return { status: res.status, stdout: String(res.stdout || ''), stderr: String(res.stderr || '') };
}

function parseJsonStdout(result: CliResult): Record<string, any> {
  return JSON.parse(result.stdout.trim()) as Record<string, any>;
}

const SENTINEL_NAME = 'sync-import-sentinel';
const STALE_TABLE = 'sync_import_stale_only';
const STALE_VIEW = 'sync_import_stale_view';
const UPLOAD_FIXTURES = ['11111111-1111-4111-8111-111111111111.bin', '22222222-2222-4222-8222-222222222222.bin'];

/** 用真实 mysqldump 生成排除三表后的 dump.gz（模拟 #100 拉取产物） */
function buildDumpGz(dumpPath: string): void {
  const args = [
    `--host=${DB_HOST}`,
    `--port=${DB_PORT}`,
    `--user=${DB_USER}`,
    '--single-transaction',
    '--skip-lock-tables',
    '--no-tablespaces',
    '--hex-blob',
    '--default-character-set=utf8mb4',
    '--column-statistics=0',
    ...SYNC_EXCLUDED_TABLES.map((table) => `--ignore-table=${TEST_DB_NAME}.${table}`),
    TEST_DB_NAME,
  ];
  const res = spawnSync('mysqldump', args, {
    env: { ...process.env, MYSQL_PWD: DB_PASSWORD },
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error(`测试夹具 mysqldump 失败：${String(res.stderr || '')}`);
  }
  fs.writeFileSync(dumpPath, zlib.gzipSync(res.stdout));
}

function buildUploadsTar(sourceDir: string, tarPath: string): void {
  // 相对路径调用：同时兼容 Windows 自带 bsdtar 与 Git 的 GNU tar（避免 --force-local / 盘符差异）
  const baseDir = path.dirname(tarPath);
  const relSource = path.relative(baseDir, sourceDir).replace(/\\/g, '/');
  const res = spawnSync('tar', ['-czf', path.basename(tarPath), '-C', relSource, '.'], {
    cwd: baseDir,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (res.status !== 0) {
    throw new Error(`测试夹具 tar 失败：${res.stderr || ''}`);
  }
}

async function tableExists(name: string): Promise<boolean> {
  const rows = await queryRows<{ n: number }>(
    'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
    [TEST_DB_NAME, name],
  );
  return Number(rows[0].n) > 0;
}

async function countRows(table: string): Promise<number> {
  const rows = await queryRows<{ n: number }>(`SELECT COUNT(*) AS n FROM \`${table}\``);
  return Number(rows[0].n);
}

async function cleanupApplyFixtures(): Promise<void> {
  await executeSql(`DROP VIEW IF EXISTS \`${STALE_VIEW}\``);
  await executeSql(`DROP TABLE IF EXISTS \`${STALE_TABLE}\``);
  await executeSql('DELETE FROM sys_deploy_server WHERE name = ?', [SENTINEL_NAME]);
}

describe('发布管理：#101 本机覆盖导入执行器（守卫 / 计划 / 覆盖导入，Seam A，隔离库）', () => {
  const probeTable = 'sync_import_probe_old';
  const probeView = 'sync_import_probe_view';
  let tempRoot = '';
  let sourceUploadsDir = '';
  let targetUploadsDir = '';
  let dumpFile = '';
  let uploadsTar = '';
  let backupDir = '';

  beforeAll(async () => {
    // 自给自足：不依赖其它测试文件遗留的 schema
    await executeSql('CREATE TABLE IF NOT EXISTS `sys_user` (id INT PRIMARY KEY)');
    await executeSql(
      'CREATE TABLE IF NOT EXISTS `sys_deploy_server` (id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(64), host VARCHAR(255), ssh_port INT, username VARCHAR(64), auth_type VARCHAR(32), secret_enc TEXT, remark VARCHAR(255), created_at DATETIME, updated_at DATETIME)',
    );
    await executeSql('CREATE TABLE IF NOT EXISTS `sys_deploy_env` (id INT PRIMARY KEY)');
    await executeSql('CREATE TABLE IF NOT EXISTS `sys_deploy_job` (id INT PRIMARY KEY)');
    await executeSql(`DROP VIEW IF EXISTS \`${probeView}\``);
    await executeSql(`DROP TABLE IF EXISTS \`${probeTable}\``);
    await executeSql(`CREATE TABLE \`${probeTable}\` (id INT PRIMARY KEY, note VARCHAR(32))`);
    await executeSql(`INSERT INTO \`${probeTable}\` (id, note) VALUES (1, 'probe')`);
    await executeSql(`CREATE VIEW \`${probeView}\` AS SELECT id FROM \`${probeTable}\``);

    const cacheRoot = path.resolve(SERVER_DIR, '..', 'node_modules', '.cache');
    fs.mkdirSync(cacheRoot, { recursive: true });
    tempRoot = fs.mkdtempSync(path.join(cacheRoot, 'lc-sync-import-cli-'));
    sourceUploadsDir = path.join(tempRoot, 'source-uploads');
    targetUploadsDir = path.join(tempRoot, 'target-uploads');
    backupDir = path.join(tempRoot, 'backups');
    fs.mkdirSync(sourceUploadsDir, { recursive: true });
    fs.mkdirSync(targetUploadsDir, { recursive: true });
    for (const name of UPLOAD_FIXTURES) {
      fs.writeFileSync(path.join(sourceUploadsDir, name), `fixture-${name}`);
    }
    dumpFile = path.join(tempRoot, 'db.sql.gz');
    uploadsTar = path.join(tempRoot, 'uploads.tar.gz');
    buildUploadsTar(sourceUploadsDir, uploadsTar);
  });

  afterAll(async () => {
    await cleanupApplyFixtures();
    await executeSql(`DROP VIEW IF EXISTS \`${probeView}\``);
    await executeSql(`DROP TABLE IF EXISTS \`${probeTable}\``);
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  function seedTargetUploadsOrphans(): void {
    fs.rmSync(targetUploadsDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(targetUploadsDir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(targetUploadsDir, 'orphan.txt'), 'orphan');
    fs.writeFileSync(path.join(targetUploadsDir, 'nested', 'stale.bin'), 'stale');
  }

  function applyBaseArgs(extra: string[] = []): string[] {
    return [
      '--apply',
      '--allow-isolated-test-db',
      '--database',
      TEST_DB_NAME,
      '--confirm-database',
      TEST_DB_NAME,
      '--backup-dir',
      backupDir,
      ...extra,
    ];
  }

  test('--help 输出用法并以 0 退出（不连接数据库）', () => {
    const res = runSyncImport(['--help'], { LC_RUNTIME_ENV: undefined });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('db:sync:import');
    expect(res.stdout).toContain('--confirm-database');
  });

  test('守卫 fail-closed：LC_RUNTIME_ENV 未显式设置/为空/非法/production 一律拒绝（exit 2）', () => {
    const cases: Array<{ env: string | undefined; text: string }> = [
      { env: undefined, text: '未显式设置 LC_RUNTIME_ENV' },
      { env: '   ', text: '未显式设置 LC_RUNTIME_ENV' },
      { env: 'production', text: '仅允许 development 或 test' },
      { env: 'staging', text: '非法的 LC_RUNTIME_ENV' },
    ];
    for (const item of cases) {
      const res = runSyncImport([], { LC_RUNTIME_ENV: item.env });
      expect(res.status, String(item.env)).toBe(2);
      expect(res.stderr, String(item.env)).toContain(item.text);
      expect(res.stdout).toBe('');
    }
  });

  test('守卫：非本机 MYSQL_HOST / 非法库名 / 隔离库需显式开关 / 未知参数均拒绝（exit 2）', () => {
    const remote = runSyncImport([], { MYSQL_HOST: '10.0.0.9' });
    expect(remote.status).toBe(2);
    expect(remote.stderr).toContain('非本机');

    const badName = runSyncImport(['--database', 'bad;drop']);
    expect(badName.status).toBe(2);
    expect(badName.stderr).toContain('非法的数据库名');

    const isolated = runSyncImport(['--database', TEST_DB_NAME]);
    expect(isolated.status).toBe(2);
    expect(isolated.stderr).toContain('--allow-isolated-test-db');

    const unknown = runSyncImport(['--bogus']);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain('未知参数');
  });

  test('守卫：--apply 必须 --confirm-database 与目标库一致、必须提供 --db-file、uploads 成对且目录为绝对路径', () => {
    const base = ['--allow-isolated-test-db', '--database', TEST_DB_NAME];
    const noConfirm = runSyncImport(['--apply', ...base]);
    expect(noConfirm.status).toBe(2);
    expect(noConfirm.stderr).toContain('--confirm-database');

    const mismatch = runSyncImport(['--apply', ...base, '--confirm-database', 'OtherDb']);
    expect(mismatch.status).toBe(2);
    expect(mismatch.stderr).toContain('--confirm-database');

    const noDbFile = runSyncImport(['--apply', ...base, '--confirm-database', TEST_DB_NAME]);
    expect(noDbFile.status).toBe(2);
    expect(noDbFile.stderr).toContain('--db-file');

    const halfUploads = runSyncImport([
      '--apply',
      ...base,
      '--confirm-database',
      TEST_DB_NAME,
      '--db-file',
      path.join(SERVER_DIR, 'package.json'),
      '--uploads-file',
      path.join(SERVER_DIR, 'package.json'),
    ]);
    expect(halfUploads.status).toBe(2);
    expect(halfUploads.stderr).toContain('--uploads-dir');

    const relativeUploads = runSyncImport([
      '--apply',
      ...base,
      '--confirm-database',
      TEST_DB_NAME,
      '--db-file',
      path.join(SERVER_DIR, 'package.json'),
      '--uploads-file',
      path.join(SERVER_DIR, 'package.json'),
      '--uploads-dir',
      'relative/uploads',
    ]);
    expect(relativeUploads.status).toBe(2);
    expect(relativeUploads.stderr).toContain('绝对路径');
  });

  test('计划模式（默认只读）：枚举待 DROP 的表/视图并排除部署台账三表，不改库', async () => {
    const res = runSyncImport(['--allow-isolated-test-db', '--database', TEST_DB_NAME]);
    expect(res.status, res.stderr).toBe(0);
    const report = parseJsonStdout(res);
    expect(report).toMatchObject({ mode: 'plan', database: TEST_DB_NAME, runtimeEnv: 'development' });
    const plan = report.plan as {
      dropTables: string[];
      dropViews: string[];
      preserveTables: string[];
      skipped: string[];
    };
    expect(plan.dropTables).toContain('sys_user');
    expect(plan.dropTables).toContain(probeTable);
    expect(plan.dropViews).toContain(probeView);
    for (const table of ['sys_deploy_server', 'sys_deploy_env', 'sys_deploy_job']) {
      expect(plan.dropTables).not.toContain(table);
      expect(plan.preserveTables).toContain(table);
      expect(plan.skipped).toContain(table);
    }
    // 只读计划不产生任何改动
    const probe = await queryRows<{ note: string }>(`SELECT note FROM \`${probeTable}\``);
    expect(probe).toEqual([{ note: 'probe' }]);
    const viewExists = await queryRows<{ n: number }>(
      'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
      [TEST_DB_NAME, probeView],
    );
    expect(Number(viewExists[0].n)).toBe(1);
    expect(res.stderr).toContain('[db:sync:import]');
  });

  test('快照失败零改动：backup-dir 为文件时 exit 1，库与上传目录都不变', async () => {
    buildDumpGz(dumpFile);
    seedTargetUploadsOrphans();
    await executeSql(`DROP TABLE IF EXISTS \`${STALE_TABLE}\``);
    await executeSql(`CREATE TABLE \`${STALE_TABLE}\` (id INT PRIMARY KEY)`);
    const notADir = path.join(tempRoot, 'backup-is-a-file');
    fs.writeFileSync(notADir, 'x');
    const res = runSyncImport(
      applyBaseArgs(['--db-file', dumpFile, '--uploads-file', uploadsTar, '--uploads-dir', targetUploadsDir]).map(
        (arg) => (arg === backupDir ? notADir : arg),
      ),
    );
    expect(res.status, res.stderr).toBe(1);
    expect(res.stderr).toContain('安全快照失败，已中止（零改动）');
    expect(await tableExists(STALE_TABLE)).toBe(true);
    expect(await tableExists(probeTable)).toBe(true);
    expect(fs.existsSync(path.join(targetUploadsDir, 'orphan.txt'))).toBe(true);
    expect(fs.existsSync(path.join(targetUploadsDir, UPLOAD_FIXTURES[0]))).toBe(false);
    await executeSql(`DROP TABLE IF EXISTS \`${STALE_TABLE}\``);
  });

  test('产物校验失败零改动：损坏的 dump.gz 或非 gzip 的 uploads 归档在快照前被拒绝', async () => {
    seedTargetUploadsOrphans();
    await executeSql(`DROP TABLE IF EXISTS \`${STALE_TABLE}\``);
    await executeSql(`CREATE TABLE \`${STALE_TABLE}\` (id INT PRIMARY KEY)`);
    const backupProbeDir = path.join(backupDir, 'validation-probe');
    fs.rmSync(backupProbeDir, { recursive: true, force: true });
    const badDump = path.join(tempRoot, 'bad-db.sql.gz');
    fs.writeFileSync(badDump, 'this is not gzip');

    const badDb = runSyncImport([
      ...applyBaseArgs(['--db-file', badDump, '--uploads-file', uploadsTar, '--uploads-dir', targetUploadsDir]).map(
        (arg) => (arg === backupDir ? backupProbeDir : arg),
      ),
    ]);
    expect(badDb.status, badDb.stderr).toBe(1);
    expect(badDb.stderr).toContain('gzip');
    expect(await tableExists(STALE_TABLE)).toBe(true);
    expect(fs.existsSync(path.join(targetUploadsDir, 'orphan.txt'))).toBe(true);
    expect(fs.existsSync(backupProbeDir) ? fs.readdirSync(backupProbeDir) : []).toEqual([]);

    buildDumpGz(dumpFile);
    const badUploads = runSyncImport(
      applyBaseArgs([
        '--db-file',
        dumpFile,
        '--uploads-file',
        path.join(SERVER_DIR, 'package.json'),
        '--uploads-dir',
        targetUploadsDir,
      ]).map((arg) => (arg === backupDir ? backupProbeDir : arg)),
    );
    expect(badUploads.status, badUploads.stderr).toBe(1);
    expect(badUploads.stderr).toContain('gzip');
    expect(fs.existsSync(path.join(targetUploadsDir, 'orphan.txt'))).toBe(true);
    expect(fs.existsSync(backupProbeDir) ? fs.readdirSync(backupProbeDir) : []).toEqual([]);
    await executeSql(`DROP TABLE IF EXISTS \`${STALE_TABLE}\``);
  });

  test('覆盖导入成功：先快照、uploads 整体替换、DROP 非排除表/视图并导入、保留部署三表', async () => {
    await cleanupApplyFixtures();
    buildDumpGz(dumpFile);
    // dump 之后再制造：排除表哨兵行（若未排除会被 DROP/覆盖丢失）与仅在旧库存在的表/视图（证明「原先的全部删除」）
    await executeSql(
      `INSERT INTO sys_deploy_server (name, host, ssh_port, username, auth_type, secret_enc, remark, created_at, updated_at)
       VALUES (?, '127.0.0.1', 22, 'tester', 'password', NULL, '', NOW(), NOW())`,
      [SENTINEL_NAME],
    );
    await executeSql(`DROP VIEW IF EXISTS \`${STALE_VIEW}\``);
    await executeSql(`DROP TABLE IF EXISTS \`${STALE_TABLE}\``);
    await executeSql(`CREATE TABLE \`${STALE_TABLE}\` (id INT PRIMARY KEY)`);
    await executeSql(`CREATE VIEW \`${STALE_VIEW}\` AS SELECT id FROM \`${STALE_TABLE}\``);
    seedTargetUploadsOrphans();

    const userCountBefore = await countRows('sys_user');
    const deployRowCountsBefore: Record<string, number> = {};
    for (const table of SYNC_EXCLUDED_TABLES) deployRowCountsBefore[table] = await countRows(table);
    const dumpUncompressedBytes = zlib.gunzipSync(fs.readFileSync(dumpFile)).length;

    fs.rmSync(backupDir, { recursive: true, force: true });
    const res = runSyncImport(
      applyBaseArgs(['--db-file', dumpFile, '--uploads-file', uploadsTar, '--uploads-dir', targetUploadsDir]),
    );
    expect(res.status, res.stderr).toBe(0);
    const report = parseJsonStdout(res);
    expect(report).toMatchObject({ mode: 'apply', database: TEST_DB_NAME, runtimeEnv: 'development' });
    expect(report.uploads).toMatchObject({ replaced: true, entries: UPLOAD_FIXTURES.length });
    expect(report.dropped.tables).toContain(STALE_TABLE);
    expect(report.dropped.tables).toContain('sys_user');
    expect(report.dropped.views).toContain(STALE_VIEW);
    for (const table of SYNC_EXCLUDED_TABLES) {
      expect(report.dropped.tables).not.toContain(table);
      expect(report.dropped.views).not.toContain(table);
      expect(report.preserved[table]).toBe(deployRowCountsBefore[table]);
    }
    expect(report.imported).toMatchObject({
      file: 'db.sql.gz',
      uncompressedBytes: dumpUncompressedBytes,
    });
    expect(res.stderr).toContain('安全快照');

    // 快照真实存在且为 mysqldump 产物
    expect(typeof report.backup.filePath).toBe('string');
    expect(report.backup.sizeBytes).toBeGreaterThan(0);
    expect(fs.readFileSync(report.backup.filePath, 'utf8')).toContain('-- MySQL dump');
    expect(res.stderr).not.toContain(DB_PASSWORD);

    // 数据库：旧库独有表/视图被删；dump 内表/视图恢复；排除三表保留（仅 dump 后插入的哨兵行仍在）
    expect(await tableExists(STALE_TABLE)).toBe(false);
    expect(await tableExists(STALE_VIEW)).toBe(false);
    expect(await tableExists(probeTable)).toBe(true);
    expect(await tableExists(probeView)).toBe(true);
    const probeRows = await queryRows<{ note: string }>(`SELECT note FROM \`${probeTable}\``);
    expect(probeRows).toEqual([{ note: 'probe' }]);
    expect(await countRows('sys_user')).toBe(userCountBefore);
    for (const table of SYNC_EXCLUDED_TABLES) {
      expect(await countRows(table)).toBe(deployRowCountsBefore[table]);
    }
    const sentinelRows = await queryRows<{ name: string }>('SELECT name FROM sys_deploy_server WHERE name = ?', [
      SENTINEL_NAME,
    ]);
    expect(sentinelRows).toEqual([{ name: SENTINEL_NAME }]);

    // 上传目录：先清空再解包，仅剩归档内文件（孤儿文件与旧子目录不残留）
    const actualUploads = fs.readdirSync(targetUploadsDir).sort();
    expect(actualUploads).toEqual([...UPLOAD_FIXTURES].sort());
    expect(fs.existsSync(path.join(targetUploadsDir, 'orphan.txt'))).toBe(false);
    expect(fs.existsSync(path.join(targetUploadsDir, 'nested'))).toBe(false);
    for (const name of UPLOAD_FIXTURES) {
      expect(fs.readFileSync(path.join(targetUploadsDir, name), 'utf8')).toBe(`fixture-${name}`);
    }
  });

  test('Windows 系统自带 bsdtar 作为 PATH 首个 tar 时：产物校验与 uploads 整体替换仍成功', async () => {
    if (process.platform !== 'win32') return;
    const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
    if (!fs.existsSync(path.join(system32, 'tar.exe'))) return;
    await cleanupApplyFixtures();
    buildDumpGz(dumpFile);
    await executeSql(`DROP TABLE IF EXISTS \`${probeTable}\``);
    await executeSql(`CREATE TABLE \`${probeTable}\` (id INT PRIMARY KEY, note VARCHAR(32))`);
    await executeSql(`INSERT INTO \`${probeTable}\` (id, note) VALUES (1, 'probe')`);
    seedTargetUploadsOrphans();
    const res = runSyncImport(
      applyBaseArgs(['--db-file', dumpFile, '--uploads-file', uploadsTar, '--uploads-dir', targetUploadsDir]),
      { PATH: `${system32}${path.delimiter}${process.env.PATH || ''}` },
    );
    expect(res.status, res.stderr).toBe(0);
    const report = parseJsonStdout(res);
    expect(report.uploads).toMatchObject({ replaced: true, entries: UPLOAD_FIXTURES.length });
    expect(fs.readdirSync(targetUploadsDir).sort()).toEqual([...UPLOAD_FIXTURES].sort());
  });
});
