import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

/**
 * 票 #86：开发环境存量清理 CLI 黑盒测试（Seam：scripts/test/**，不经 HTTP）。
 * 只作用于隔离库：MYSQL_DATABASE_TEST（按票隔离，如 lingcraft-oa-v5-t86），缺省沿用约定的
 * LingCraft-OA-scripts-test；绝不触碰开发库与 LingCraft-OA-test。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SERVER_DIR = path.join(REPO_ROOT, 'server');
const CLI_PATH = path.join(SERVER_DIR, 'scripts', 'clean-dev-legacy.mjs');
const TEST_DB = process.env.MYSQL_DATABASE_TEST || 'LingCraft-OA-scripts-test';

const connectionOptions = {
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'root',
  password: process.env.MYSQL_PASSWORD || '123456',
  charset: 'utf8mb4_unicode_ci',
  allowPublicKeyRetrieval: true,
};

async function withConnection(database, fn) {
  const conn = await mysql.createConnection(database ? { ...connectionOptions, database } : connectionOptions);
  try {
    return await fn(conn);
  } finally {
    await conn.end();
  }
}

async function queryRows(sql, params = []) {
  return withConnection(TEST_DB, async (conn) => {
    const [rows] = await conn.query(sql, params);
    return rows;
  });
}

async function executeSql(sql, params = []) {
  await withConnection(TEST_DB, (conn) => conn.query(sql, params));
}

async function resetScriptsDatabase() {
  await withConnection(undefined, async (conn) => {
    await conn.query(
      'CREATE DATABASE IF NOT EXISTS `' + TEST_DB + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci',
    );
    await conn.query('USE `' + TEST_DB + '`');
    const [rows] = await conn.query('SHOW TABLES');
    for (const row of rows) {
      const table = String(Object.values(row)[0]);
      await conn.query('DROP TABLE IF EXISTS `' + table.replace(/`/g, '``') + '`');
    }
  });
}

function runCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: SERVER_DIR,
      // 目标库一律由 --database / MYSQL_DATABASE 指向隔离库，避免误触开发库
      env: { ...process.env, LC_RUNTIME_ENV: 'development', MYSQL_DATABASE: TEST_DB, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function parseJsonOutput(stdout) {
  const start = stdout.indexOf('{');
  expect(start).toBeGreaterThanOrEqual(0);
  return JSON.parse(stdout.slice(start));
}

async function createFixture() {
  await resetScriptsDatabase();

  await executeSql(`
    CREATE TABLE \`form_def\` (
      \`id\` bigint NOT NULL AUTO_INCREMENT,
      \`name\` varchar(64) NOT NULL,
      \`table_name\` varchar(64) NOT NULL,
      \`fields\` text NOT NULL,
      \`layout\` text NOT NULL,
      \`rule\` text NULL,
      \`draft_enabled\` tinyint(1) NOT NULL DEFAULT 0,
      \`merge_save_submit\` tinyint(1) NOT NULL DEFAULT 0,
      \`buttons\` text NULL,
      \`settings\` text NULL,
      \`is_deleted\` tinyint(1) NOT NULL DEFAULT 0,
      \`created_at\` datetime NOT NULL,
      \`updated_at\` datetime NOT NULL,
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await executeSql(`
    CREATE TABLE \`view_def\` (
      \`id\` bigint NOT NULL AUTO_INCREMENT,
      \`name\` varchar(64) NOT NULL,
      \`source_type\` varchar(16) NOT NULL,
      \`form_id\` bigint NULL,
      \`api_config\` text NULL,
      \`columns\` text NOT NULL,
      \`joins\` text NULL,
      \`selection_mode\` varchar(16) NOT NULL,
      \`search_items\` text NOT NULL,
      \`buttons\` text NULL,
      \`page_size\` int NOT NULL,
      \`is_deleted\` tinyint(1) NOT NULL DEFAULT 0,
      \`created_at\` datetime NOT NULL,
      \`updated_at\` datetime NOT NULL,
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await executeSql(`
    CREATE TABLE \`flow_def\` (
      \`id\` bigint NOT NULL AUTO_INCREMENT,
      \`name\` varchar(64) NOT NULL,
      \`form_id\` bigint NULL,
      \`definition\` text NOT NULL,
      \`is_deleted\` tinyint(1) NOT NULL DEFAULT 0,
      \`created_at\` datetime NOT NULL,
      \`updated_at\` datetime NOT NULL,
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await executeSql(`
    CREATE TABLE \`sys_file\` (
      \`id\` bigint NOT NULL AUTO_INCREMENT,
      \`name\` varchar(255) NOT NULL,
      \`storage_key\` varchar(64) NOT NULL,
      \`size\` bigint NOT NULL,
      \`mime\` varchar(128) NOT NULL,
      \`folder_id\` bigint NULL,
      \`source\` varchar(16) NOT NULL,
      \`uploader_id\` bigint NULL,
      \`is_deleted\` tinyint(1) NOT NULL DEFAULT 0,
      \`deleted_by\` bigint NULL,
      \`deleted_at\` datetime NULL,
      \`created_at\` datetime NOT NULL,
      \`updated_at\` datetime NOT NULL,
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await executeSql(`
    CREATE TABLE \`sys_button\` (
      \`id\` bigint NOT NULL AUTO_INCREMENT,
      \`code\` varchar(64) NOT NULL,
      \`name\` varchar(64) NOT NULL,
      \`icon\` varchar(64) NOT NULL DEFAULT '',
      \`type\` varchar(16) NOT NULL DEFAULT 'standard',
      \`builtin\` tinyint(1) NOT NULL DEFAULT 1,
      PRIMARY KEY (\`id\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // 业务表：lc_form_1 含已废弃字段的物理列（清理后列必须仍在），lc_form_2 属软删表单，lc_form_orphan 无表单定义
  for (const table of ['lc_form_1', 'lc_form_2', 'lc_form_orphan']) {
    await executeSql(`
      CREATE TABLE \`${table}\` (
        \`id\` bigint NOT NULL AUTO_INCREMENT,
        \`title\` varchar(255) NULL,
        \`owner\` bigint NULL,
        \`dept\` bigint NULL,
        \`created_at\` datetime NOT NULL,
        \`updated_at\` datetime NOT NULL,
        \`is_deleted\` tinyint(1) NOT NULL DEFAULT 0,
        \`flow_status\` varchar(32) NOT NULL DEFAULT 'none',
        PRIMARY KEY (\`id\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  const formFields = [
    {
      name: 'title',
      label: '标题',
      type: 'input',
      required: true,
      defaultValue: null,
      placeholder: '',
      options: [],
      hidden: false,
    },
    {
      name: 'owner',
      label: '负责人',
      type: 'userSelect',
      required: false,
      defaultValue: null,
      placeholder: '',
      options: [],
      hidden: false,
    },
    {
      name: 'dept',
      label: '部门',
      type: 'deptSelect',
      required: false,
      defaultValue: null,
      placeholder: '',
      options: [],
      hidden: false,
    },
  ];
  const formLayout = [
    { type: 'field', name: 'title' },
    { type: 'field', name: 'owner' },
    {
      type: 'grid',
      cols: 2,
      cells: [
        [
          { type: 'field', name: 'dept' },
          { type: 'field', name: 'title' },
        ],
      ],
    },
    {
      type: 'button',
      buttonId: 0,
      action: 'submit',
      label: '提交',
      icon: 'Check',
      buttonStyle: 'primary',
      position: 'formFooter',
    },
  ];
  const formRule = {
    rule: [
      { type: 'input', _fc_drag_tag: 'input', field: 'title', title: '标题', $required: true },
      { type: 'lcUserSelect', _fc_drag_tag: 'lcUserSelect', field: 'owner', title: '负责人' },
      { type: 'lcDeptSelect', _fc_drag_tag: 'lcDeptSelect', field: 'dept', title: '部门' },
      {
        type: 'lcButton',
        _fc_drag_tag: 'lcButton',
        props: { key: 'audit', label: '审核', icon: 'Stamp', buttonStyle: 'default', position: 'formInline' },
      },
    ],
    option: {},
  };
  const formButtons = [
    { buttonId: 1, label: '', icon: 'Plus', visible: true, sort: 10 },
    {
      action: null,
      buttonId: 0,
      key: 'export',
      label: '导出',
      icon: 'Download',
      visible: true,
      sort: 20,
      events: { click: '$FNX:function onClick($inject){}' },
    },
  ];

  await executeSql(
    'INSERT INTO `form_def` (`id`,`name`,`table_name`,`fields`,`layout`,`rule`,`buttons`,`is_deleted`,`created_at`,`updated_at`) VALUES (?,?,?,?,?,?,?,?,NOW(),NOW())',
    [
      1,
      '含废弃字段表单',
      'lc_form_1',
      JSON.stringify(formFields),
      JSON.stringify(formLayout),
      JSON.stringify(formRule),
      JSON.stringify(formButtons),
      0,
    ],
  );
  await executeSql(
    'INSERT INTO `form_def` (`id`,`name`,`table_name`,`fields`,`layout`,`rule`,`buttons`,`is_deleted`,`created_at`,`updated_at`) VALUES (?,?,?,?,?,?,?,?,NOW(),NOW())',
    [
      2,
      '软删表单',
      'lc_form_2',
      JSON.stringify([formFields[0]]),
      JSON.stringify([{ type: 'field', name: 'title' }]),
      null,
      null,
      1,
    ],
  );

  const viewButtons = [
    {
      action: 'add',
      buttonId: 1,
      label: '',
      icon: 'Plus',
      position: 'toolbar',
      visible: true,
      sort: 10,
      templateUrl: '',
    },
    { action: 'edit', buttonId: 2, label: '', icon: '', position: 'row', visible: true, sort: 20, templateUrl: '' },
  ];
  await executeSql(
    'INSERT INTO `view_def` (`id`,`name`,`source_type`,`form_id`,`columns`,`selection_mode`,`search_items`,`buttons`,`page_size`,`is_deleted`,`created_at`,`updated_at`) VALUES (?,?,?,?,?,?,?,?,?,?,NOW(),NOW())',
    [1, '含图标视图', 'single', 1, '[]', 'multi', '[]', JSON.stringify(viewButtons), 10, 0],
  );
  await executeSql(
    'INSERT INTO `view_def` (`id`,`name`,`source_type`,`form_id`,`columns`,`selection_mode`,`search_items`,`buttons`,`page_size`,`is_deleted`,`created_at`,`updated_at`) VALUES (?,?,?,?,?,?,?,?,?,?,NOW(),NOW())',
    [2, '默认按钮视图', 'single', 2, '[]', 'multi', '[]', null, 10, 0],
  );

  const flowDefinition = {
    version: 3,
    nodes: [
      { id: 'start', type: 'start', name: '开始' },
      { id: 'approve', type: 'approval', name: '审批' },
      { id: 'end', type: 'end', name: '结束' },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'start', targetNodeId: 'approve' },
      { id: 'e2', sourceNodeId: 'approve', targetNodeId: 'end', button: { name: '同意', icon: 'CircleCheck' } },
      { id: 'e3', sourceNodeId: 'approve', targetNodeId: 'end', button: { name: '驳回', icon: null } },
    ],
  };
  await executeSql(
    'INSERT INTO `flow_def` (`id`,`name`,`form_id`,`definition`,`is_deleted`,`created_at`,`updated_at`) VALUES (?,?,?,?,?,NOW(),NOW())',
    [1, '含图标流程', 1, JSON.stringify(flowDefinition), 0],
  );

  await executeSql(
    'INSERT INTO `sys_file` (`id`,`name`,`storage_key`,`size`,`mime`,`source`,`is_deleted`,`created_at`,`updated_at`) VALUES (?,?,?,?,?,?,?,NOW(),NOW()), (?,?,?,?,?,?,?,NOW(),NOW())',
    [1, 'a.txt', 'key-a', 12, 'text/plain', 'file', 0, 2, 'b.png', 'key-b', 34, 'image/png', 'business', 0],
  );
  await executeSql(
    "INSERT INTO `sys_button` (`id`,`code`,`name`,`icon`,`type`,`builtin`) VALUES (1,'action:add','新增','Plus','standard',1), (2,'action:edit','编辑','Edit','standard',1)",
  );

  for (const table of ['lc_form_1', 'lc_form_2', 'lc_form_orphan']) {
    const rows = table === 'lc_form_orphan' ? 1 : table === 'lc_form_1' ? 3 : 2;
    for (let index = 1; index <= rows; index += 1) {
      await executeSql(
        `INSERT INTO \`${table}\` (\`title\`,\`owner\`,\`dept\`,\`created_at\`,\`updated_at\`) VALUES (?,?,?,NOW(),NOW())`,
        [`${table}-${index}`, index, index],
      );
    }
  }
}

async function readDefinitionSnapshot() {
  const [forms, views, flows, files, buttons, form1Columns] = await Promise.all([
    queryRows('SELECT `id`,`fields`,`layout`,`rule`,`buttons` FROM `form_def` ORDER BY `id`'),
    queryRows('SELECT `id`,`buttons` FROM `view_def` ORDER BY `id`'),
    queryRows('SELECT `id`,`definition` FROM `flow_def` ORDER BY `id`'),
    queryRows('SELECT `id`,`storage_key` FROM `sys_file` ORDER BY `id`'),
    queryRows('SELECT `id`,`icon` FROM `sys_button` ORDER BY `id`'),
    queryRows('SHOW COLUMNS FROM `lc_form_1`'),
  ]);
  return {
    forms: JSON.stringify(forms),
    views: JSON.stringify(views),
    flows: JSON.stringify(flows),
    files: JSON.stringify(files),
    buttons: JSON.stringify(buttons),
    form1Columns: form1Columns.map((row) => String(row.Field)),
  };
}

async function countRows(table) {
  const rows = await queryRows(`SELECT COUNT(*) AS total FROM \`${table}\``);
  return Number(rows[0].total);
}

describe('clean-dev-legacy（票 #86 开发环境存量清理）', () => {
  let backupRoot = '';

  beforeAll(async () => {
    backupRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lingcraft-clean-dev-test-'));
  });

  afterAll(async () => {
    await withConnection(undefined, async (conn) => {
      await conn.query('DROP DATABASE IF EXISTS `' + TEST_DB + '`');
    });
    if (backupRoot) {
      await fs.rm(backupRoot, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    await createFixture();
  });

  test('1. 守卫：LC_RUNTIME_ENV=test / production 直接拒绝且不改库', async () => {
    const before = await readDefinitionSnapshot();
    for (const role of ['test', 'production']) {
      const result = await runCli(['--apply', '--allow-isolated-test-db', '--database', TEST_DB], {
        LC_RUNTIME_ENV: role,
      });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain('仅允许 development');
    }
    expect(await readDefinitionSnapshot()).toEqual(before);
    expect(await countRows('lc_form_1')).toBe(3);
  });

  test('2. 守卫：隔离/测试库名未带 --allow-isolated-test-db 时拒绝且不改库', async () => {
    const before = await readDefinitionSnapshot();
    const result = await runCli(['--apply', '--database', TEST_DB]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('--allow-isolated-test-db');
    expect(await readDefinitionSnapshot()).toEqual(before);
    expect(await countRows('lc_form_1')).toBe(3);
  });

  test('3. 未传 --apply 只输出计划：业务行数 / 待置空 icon / 待移除废弃字段，且不改库', async () => {
    const before = await readDefinitionSnapshot();
    const result = await runCli(['--allow-isolated-test-db', '--database', TEST_DB]);
    expect(result.code).toBe(0);
    const output = parseJsonOutput(result.stdout);
    expect(output.mode).toBe('plan');
    expect(output.database).toBe(TEST_DB);
    expect(output.plan.totals.businessRows).toBe(5);
    expect(output.plan.totals.deprecatedFields).toBe(2);
    expect(output.plan.icons).toMatchObject({
      viewButtons: 1,
      formButtons: 2,
      formLayoutButtons: 2,
      flowEdgeButtons: 1,
      total: 6,
    });
    expect(output.plan.businessTables.map((item) => item.tableName)).toEqual(['lc_form_1', 'lc_form_2']);
    expect(output.plan.untouchedTables).toEqual(['lc_form_orphan']);
    expect(await readDefinitionSnapshot()).toEqual(before);
    expect(await countRows('lc_form_1')).toBe(3);
  });

  test('4. 库名缺省取 MYSQL_DATABASE（与现有脚本一致）', async () => {
    const result = await runCli(['--allow-isolated-test-db']);
    expect(result.code).toBe(0);
    expect(parseJsonOutput(result.stdout).database).toBe(TEST_DB);
  });

  test('5. --apply：先快照再清理（业务行清空 / icon 置空 / 废弃字段移除 / 定义与文件保留）', async () => {
    const backupDir = path.join(backupRoot, 'apply');
    const result = await runCli([
      '--apply',
      '--allow-isolated-test-db',
      '--database',
      TEST_DB,
      '--backup-dir',
      backupDir,
    ]);
    expect(result.code).toBe(0);
    const output = parseJsonOutput(result.stdout);
    expect(output.mode).toBe('apply');
    expect(output.applied.businessRowsDeleted).toBe(5);
    expect(output.applied.iconsCleared).toBe(6);
    expect(output.applied.deprecatedFieldsRemoved).toBe(2);
    expect(output.after.totals).toEqual({ businessRows: 0, icons: 0, deprecatedFields: 0 });

    // 安全快照：非空 .sql，含建表与数据
    const files = (await fs.readdir(backupDir)).filter((name) => name.endsWith('.sql'));
    expect(files.length).toBeGreaterThan(0);
    const backupContent = await fs.readFile(path.join(backupDir, files[0]), 'utf8');
    expect(backupContent).toContain('CREATE TABLE');
    expect(backupContent).toContain('lc_form_1');

    // ① 业务行清空（仅按表单定义遍历；无定义的孤儿表不动）
    expect(await countRows('lc_form_1')).toBe(0);
    expect(await countRows('lc_form_2')).toBe(0);
    expect(await countRows('lc_form_orphan')).toBe(1);

    // ② icon 置空
    const [formRow] = await queryRows('SELECT `fields`,`layout`,`rule`,`buttons` FROM `form_def` WHERE `id` = 1');
    const fields = JSON.parse(formRow.fields);
    const layout = JSON.parse(formRow.layout);
    const rule = JSON.parse(formRow.rule);
    const formButtons = JSON.parse(formRow.buttons);
    expect(formButtons.map((item) => item.icon)).toEqual(['', '']);
    expect(layout.find((node) => node.type === 'button').icon).toBe('');
    expect(rule.rule.find((node) => node.type === 'lcButton').props.icon).toBe('');

    const [viewRow] = await queryRows('SELECT `buttons` FROM `view_def` WHERE `id` = 1');
    expect(JSON.parse(viewRow.buttons).map((item) => item.icon)).toEqual(['', '']);

    const [flowRow] = await queryRows('SELECT `definition` FROM `flow_def` WHERE `id` = 1');
    const edges = JSON.parse(flowRow.definition).edges;
    expect(edges.map((edge) => edge.button?.icon ?? null)).toEqual([null, null, null]);

    // ③ 废弃字段从定义移除；物理列保留（无破坏性 DDL）
    expect(fields.map((field) => field.name)).toEqual(['title']);
    expect(JSON.stringify(layout)).not.toContain('owner');
    expect(JSON.stringify(layout)).not.toContain('dept');
    expect(JSON.stringify(rule)).not.toContain('lcUserSelect');
    expect(JSON.stringify(rule)).not.toContain('lcDeptSelect');
    const columns = await queryRows('SHOW COLUMNS FROM `lc_form_1`');
    expect(columns.map((row) => String(row.Field))).toEqual(expect.arrayContaining(['owner', 'dept']));

    // ④ 保留：定义行、sys_file、sys_button 目录
    expect(await countRows('form_def')).toBe(2);
    expect(await countRows('view_def')).toBe(2);
    expect(await countRows('flow_def')).toBe(1);
    expect(await countRows('sys_file')).toBe(2);
    const catalog = await queryRows('SELECT `icon` FROM `sys_button` ORDER BY `id`');
    expect(catalog.map((row) => row.icon)).toEqual(['Plus', 'Edit']);

    // 软删表单（无废弃字段、无按钮配置）保持原样
    const [form2] = await queryRows('SELECT `fields`,`layout`,`rule`,`buttons` FROM `form_def` WHERE `id` = 2');
    expect(JSON.parse(form2.fields).map((field) => field.name)).toEqual(['title']);
    expect(form2.rule).toBeNull();
    expect(form2.buttons).toBeNull();
  });

  test('6. 幂等：第二次 --apply 计数全 0 且库状态与首次清理后一致', async () => {
    const backupDir = path.join(backupRoot, 'idempotent');
    const first = await runCli([
      '--apply',
      '--allow-isolated-test-db',
      '--database',
      TEST_DB,
      '--backup-dir',
      backupDir,
    ]);
    expect(first.code).toBe(0);
    const afterFirst = await readDefinitionSnapshot();

    const second = await runCli([
      '--apply',
      '--allow-isolated-test-db',
      '--database',
      TEST_DB,
      '--backup-dir',
      backupDir,
    ]);
    expect(second.code).toBe(0);
    const output = parseJsonOutput(second.stdout);
    expect(output.applied).toMatchObject({
      businessRowsDeleted: 0,
      iconsCleared: 0,
      deprecatedFieldsRemoved: 0,
      deprecatedNodesRemoved: 0,
      updatedRows: { form_def: 0, view_def: 0, flow_def: 0 },
    });
    expect(output.after.totals).toEqual({ businessRows: 0, icons: 0, deprecatedFields: 0 });
    expect(await readDefinitionSnapshot()).toEqual(afterFirst);
  });

  test('7. 安全快照失败即中止：零改动', async () => {
    const blockedPath = path.join(backupRoot, 'not-a-directory');
    await fs.writeFile(blockedPath, 'blocked', 'utf8');
    const before = await readDefinitionSnapshot();
    const result = await runCli([
      '--apply',
      '--allow-isolated-test-db',
      '--database',
      TEST_DB,
      '--backup-dir',
      blockedPath,
    ]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('安全快照失败');
    expect(await readDefinitionSnapshot()).toEqual(before);
    expect(await countRows('lc_form_1')).toBe(3);
  });
});
