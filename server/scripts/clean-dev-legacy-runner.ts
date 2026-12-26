import os from 'node:os';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { parseRuntimeEnv } from '../app/lib/runtime_env.ts';
import { backupDatabaseWithMysqldump, type MysqlConnectionConfig } from '../app/lib/schema_hardening.ts';

/**
 * 票 #86：开发环境存量数据清理（受控、幂等 CLI 的一次性脚本，**不是**启动 bootstrap 迁移）。
 *
 * 清理内容：
 * 1. 清空所有表单业务表的数据行（按 form_def 动态遍历；定义本身不动、物理列不 DROP）；
 * 2. 置空按钮 icon 配置：视图按钮（view_def.buttons）、表单按钮（form_def.buttons 与布局/rule 内按钮节点）、
 *    流程连线按钮（flow_def.definition.edges[].button.icon）；不动系统标准按钮目录 sys_button；
 * 3. 从表单定义 JSON（fields / layout / rule）移除已废弃的 lcUserSelect / lcDeptSelect 字段；
 * 4. 清空与业务记录关联的流程运行数据（实例 / 审批任务 / 审批历史 / 抄送记录 / 条件路由），
 *    避免工作台「我的待办 / 我的已办 / 我发起的 / 抄送我的」指向已不存在的记录。
 *
 * 保留：表单/视图/流程定义本身（含节点与连线配置）、用户/角色/菜单、sys_file 记录与磁盘文件
 * （脚本不触碰文件系统，仅写备份目录）、sys_button 目录、serial_counter 流水号计数。
 *
 * 守卫：LC_RUNTIME_ENV 必须为 development；库名匹配 *-test 或 lingcraft-oa-v<N>-t<NN> 时默认拒绝
 * （仅隔离验证可显式 --allow-isolated-test-db）；必须 --apply 才真正执行，否则只打印计划；
 * --apply 前先 mysqldump 全量快照，失败即中止（零改动）。
 */

const LOG = '[db:clean:dev]';

/** 与 server/app/module/form/lib/schema.ts 的 IDENTIFIER_PATTERN 保持一致（脚本不引入整个表单模块） */
const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
const DATABASE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** 隔离测试库名：*-test 后缀或按票隔离的 lingcraft-oa-v<N>-t<NN>（与 reset-test-db.mjs 口径一致） */
const ISOLATED_TEST_DB_PATTERN = /-test$/i;
const TICKET_TEST_DB_PATTERN = /^lingcraft-oa-v\d+-t\d+$/i;

/** 已废弃的内联用户/部门选择组件（票 #95 F8 移除；存量字段由本脚本清理） */
const DEPRECATED_FIELD_TYPES: ReadonlySet<string> = new Set([
  'userSelect',
  'deptSelect',
  'lcUserSelect',
  'lcDeptSelect',
]);

/** 绝不清理的元数据/系统表（业务表名即使被表单定义误填也不得命中） */
const PROTECTED_TABLES: ReadonlySet<string> = new Set([
  'form_def',
  'view_def',
  'flow_def',
  'dashboard_def',
  'serial_counter',
]);

/**
 * 与业务记录关联的流程运行数据表（按依赖顺序：先子表后实例表）。
 * 实例表 flow_instance 被 task / route / approval_record / cc_record 以 instanceId 引用，
 * approval_record 另以 taskId 引用 flow_task；库里无物理外键，仍按先子后父删除。
 * 流程定义 flow_def（节点/连线配置）不在此列，必须保留。
 */
const FLOW_RUNTIME_TABLES: readonly string[] = [
  'flow_approval_record',
  'flow_cc_record',
  'flow_route',
  'flow_task',
  'flow_instance',
];

/** 清理必需的元数据表（缺任一张即拒绝执行，避免半清理） */
const REQUIRED_TABLES: readonly string[] = ['form_def', 'view_def', 'flow_def'];

type Row = Record<string, unknown>;

interface CliArgs {
  apply: boolean;
  allowIsolatedTestDb: boolean;
  allowRemote: boolean;
  database?: string;
  backupDir?: string;
}

interface DefinitionSnapshot {
  tables: Set<string>;
  forms: Row[];
  views: Row[];
  flows: Row[];
  counts: { formDefs: number; viewDefs: number; flowDefs: number; sysFiles: number; sysButtons: number };
}

interface BusinessTablePlan {
  formId: number;
  formName: string;
  tableName: string;
  rows: number;
}

interface RowUpdate {
  table: 'form_def' | 'view_def' | 'flow_def';
  id: number;
  assignments: Array<{ column: string; value: string }>;
}

interface SkippedItem {
  scope: 'business-table' | 'definition-column';
  detail: string;
  reason: string;
}

interface Plan {
  businessTables: BusinessTablePlan[];
  flowRuntime: Array<{ tableName: string; rows: number }>;
  updates: RowUpdate[];
  icons: {
    viewButtons: number;
    formButtons: number;
    formLayoutButtons: number;
    flowEdgeButtons: number;
    total: number;
  };
  deprecated: {
    fieldsRemoved: number;
    nodesRemoved: number;
    forms: Array<{ formId: number; name: string; fields: string[] }>;
  };
  skipped: SkippedItem[];
  untouchedTables: string[];
  totals: { businessRows: number; flowRuntimeRows: number; icons: number; deprecatedFields: number };
}

function parseArgs(argv: string[]): CliArgs {
  const result: CliArgs = { apply: false, allowIsolatedTestDb: false, allowRemote: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`参数 ${token} 缺少取值`);
      }
      i += 1;
      return value;
    };
    switch (token) {
      case '--apply':
        result.apply = true;
        break;
      case '--allow-isolated-test-db':
        result.allowIsolatedTestDb = true;
        break;
      case '--allow-remote':
        result.allowRemote = true;
        break;
      case '--database':
        result.database = next();
        break;
      case '--backup-dir':
        result.backupDir = next();
        break;
      default:
        throw new Error(`未知参数：${token}`);
    }
  }
  return result;
}

function isPlainObject(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function readNumber(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** JSON 列容错读取：非法 JSON 返回 parsed=false（调用方跳过该列，绝不覆盖写坏数据） */
function parseJsonColumn(raw: unknown): { parsed: boolean; value: unknown } {
  if (raw === null || raw === undefined) {
    return { parsed: true, value: null };
  }
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (text === '') {
      return { parsed: true, value: null };
    }
    try {
      return { parsed: true, value: JSON.parse(text) as unknown };
    } catch {
      return { parsed: false, value: null };
    }
  }
  return { parsed: true, value: raw };
}

function quoteIdentifier(identifier: string): string {
  return `\`${identifier.replace(/`/g, '``')}\``;
}

/** 规则/布局节点是否为已废弃组件节点（按 type / 旧拖拽标记 / 旧 lcBizType 判定） */
function isDeprecatedComponentNode(node: Row): boolean {
  const type = readString(node.type);
  const tag = readString(node._fc_drag_tag);
  if (DEPRECATED_FIELD_TYPES.has(type) || DEPRECATED_FIELD_TYPES.has(tag)) {
    return true;
  }
  const props = isPlainObject(node.props) ? node.props : null;
  return props !== null && DEPRECATED_FIELD_TYPES.has(readString(props.lcBizType));
}

/** 节点是否引用了已移除的字段名（仅对带 type/_fc_drag_tag 的规则/布局节点生效，避免误删条件/映射项） */
function referencesRemovedField(node: Row, removedNames: ReadonlySet<string>): boolean {
  if (removedNames.size === 0) {
    return false;
  }
  const type = readString(node.type);
  const tag = readString(node._fc_drag_tag);
  if (type === '' && tag === '') {
    return false;
  }
  if (type === 'field' && removedNames.has(readString(node.name))) {
    return true;
  }
  return removedNames.has(readString(node.field));
}

/** 递归从数组中剔除已废弃节点（只剔除数组元素，不删除对象属性，避免误伤 option/条件配置） */
function pruneDeprecatedNodes(value: unknown, removedNames: ReadonlySet<string>): { value: unknown; removed: number } {
  if (Array.isArray(value)) {
    const next: unknown[] = [];
    let removed = 0;
    for (const item of value) {
      if (isPlainObject(item) && (isDeprecatedComponentNode(item) || referencesRemovedField(item, removedNames))) {
        removed += 1;
        continue;
      }
      const inner = pruneDeprecatedNodes(item, removedNames);
      removed += inner.removed;
      next.push(inner.value);
    }
    return { value: next, removed };
  }
  if (isPlainObject(value)) {
    const next: Row = {};
    let removed = 0;
    for (const [key, item] of Object.entries(value)) {
      const inner = pruneDeprecatedNodes(item, removedNames);
      removed += inner.removed;
      next[key] = inner.value;
    }
    return { value: next, removed };
  }
  return { value, removed: 0 };
}

/** 收集已废弃节点/字段引用的字段名（供布局与 rule 按引用剔除） */
function collectDeprecatedFieldNames(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectDeprecatedFieldNames(item, into);
    }
    return;
  }
  if (!isPlainObject(value)) {
    return;
  }
  if (isDeprecatedComponentNode(value)) {
    const field = readString(value.field);
    const name = readString(value.name);
    if (field) {
      into.add(field);
    }
    if (name) {
      into.add(name);
    }
  }
  for (const item of Object.values(value)) {
    collectDeprecatedFieldNames(item, into);
  }
}

/** 置空按钮配置数组中的 icon（空串即无图标；已为空/缺省不动） */
function clearButtonArrayIcons(value: unknown): { value: unknown; cleared: number } {
  if (!Array.isArray(value)) {
    return { value, cleared: 0 };
  }
  let cleared = 0;
  const next = value.map((item) => {
    if (!isPlainObject(item)) {
      return item;
    }
    const icon = item.icon;
    if (typeof icon === 'string' && icon !== '') {
      cleared += 1;
      return { ...item, icon: '' };
    }
    return item;
  });
  return { value: cleared > 0 ? next : value, cleared };
}

/** 置空表单布局/rule 内按钮节点的 icon（布局 type=button、rule type=lcButton 的 props.icon） */
function clearFormNodeButtonIcons(value: unknown): { value: unknown; cleared: number } {
  if (Array.isArray(value)) {
    let cleared = 0;
    const next = value.map((item) => {
      const inner = clearFormNodeButtonIcons(item);
      cleared += inner.cleared;
      return inner.value;
    });
    return { value: cleared > 0 ? next : value, cleared };
  }
  if (!isPlainObject(value)) {
    return { value, cleared: 0 };
  }
  let cleared = 0;
  const next: Row = { ...value };
  const type = readString(value.type);
  const tag = readString(value._fc_drag_tag);
  if (
    (type === 'button' || type === 'lcButton' || tag === 'lcButton') &&
    typeof next.icon === 'string' &&
    next.icon !== ''
  ) {
    next.icon = '';
    cleared += 1;
  }
  const props = isPlainObject(next.props) ? { ...next.props } : null;
  if (props && (type === 'lcButton' || tag === 'lcButton') && typeof props.icon === 'string' && props.icon !== '') {
    props.icon = '';
    next.props = props;
    cleared += 1;
  }
  for (const [key, item] of Object.entries(next)) {
    const inner = clearFormNodeButtonIcons(item);
    if (inner.cleared > 0) {
      cleared += inner.cleared;
      next[key] = inner.value;
    }
  }
  return { value: cleared > 0 ? next : value, cleared };
}

/** 置空流程连线按钮 icon（v3 `{ name, icon }` 与旧版 `{ buttonId, label, icon, visible }` 均置 null） */
function clearFlowEdgeButtonIcons(definition: unknown): { value: unknown; cleared: number } {
  if (!isPlainObject(definition) || !Array.isArray(definition.edges)) {
    return { value: definition, cleared: 0 };
  }
  let cleared = 0;
  const edges = definition.edges.map((edge) => {
    if (!isPlainObject(edge) || !isPlainObject(edge.button)) {
      return edge;
    }
    const icon = edge.button.icon;
    if (typeof icon !== 'string' || icon === '') {
      return edge;
    }
    cleared += 1;
    return { ...edge, button: { ...edge.button, icon: null } };
  });
  return { value: cleared > 0 ? { ...definition, edges } : definition, cleared };
}

async function queryRows(conn: mysql.Connection, sql: string, params: unknown[] = []): Promise<Row[]> {
  const [rows] = await conn.query(sql, params);
  return Array.isArray(rows) ? (rows as unknown as Row[]) : [];
}

async function queryCount(conn: mysql.Connection, sql: string, params: unknown[] = []): Promise<number> {
  const rows = await queryRows(conn, sql, params);
  return rows.length > 0 ? readNumber(Object.values(rows[0])[0]) : 0;
}

async function readSnapshot(conn: mysql.Connection, database: string): Promise<DefinitionSnapshot> {
  const tableRows = await queryRows(
    conn,
    'SELECT TABLE_NAME AS tableName FROM information_schema.TABLES WHERE LOWER(TABLE_SCHEMA) = LOWER(?) AND TABLE_TYPE = ?',
    [database, 'BASE TABLE'],
  );
  const tables = new Set(tableRows.map((row) => readString(Object.values(row)[0]).toLowerCase()));

  const missing = REQUIRED_TABLES.filter((table) => !tables.has(table));
  if (missing.length > 0) {
    throw new Error(`目标库缺少核心元数据表：${missing.join('、')}（拒绝半清理）`);
  }

  const forms = await queryRows(conn, 'SELECT * FROM `form_def` ORDER BY `id`');
  const views = await queryRows(conn, 'SELECT * FROM `view_def` ORDER BY `id`');
  const flows = await queryRows(conn, 'SELECT * FROM `flow_def` ORDER BY `id`');
  const sysFiles = tables.has('sys_file') ? await queryCount(conn, 'SELECT COUNT(*) FROM `sys_file`') : 0;
  const sysButtons = tables.has('sys_button') ? await queryCount(conn, 'SELECT COUNT(*) FROM `sys_button`') : 0;

  return {
    tables,
    forms,
    views,
    flows,
    counts: { formDefs: forms.length, viewDefs: views.length, flowDefs: flows.length, sysFiles, sysButtons },
  };
}

/** 纯读计划：业务表行数、待置空 icon 数、待移除废弃字段数，以及 apply 阶段要写的行变更 */
async function buildPlan(conn: mysql.Connection, snapshot: DefinitionSnapshot): Promise<Plan> {
  const plan: Plan = {
    businessTables: [],
    flowRuntime: [],
    updates: [],
    icons: { viewButtons: 0, formButtons: 0, formLayoutButtons: 0, flowEdgeButtons: 0, total: 0 },
    deprecated: { fieldsRemoved: 0, nodesRemoved: 0, forms: [] },
    skipped: [],
    untouchedTables: [],
    totals: { businessRows: 0, flowRuntimeRows: 0, icons: 0, deprecatedFields: 0 },
  };

  const knownBusinessTables = new Set<string>();

  // ④ 流程运行数据（先子表后实例表；仅统计存在的表，缺表不报错）
  for (const tableName of FLOW_RUNTIME_TABLES) {
    if (!snapshot.tables.has(tableName)) {
      continue;
    }
    const rows = await queryCount(conn, `SELECT COUNT(*) FROM ${quoteIdentifier(tableName)}`);
    plan.flowRuntime.push({ tableName, rows });
  }

  for (const form of snapshot.forms) {
    const formId = readNumber(form.id);
    const formName = readString(form.name);
    const tableName = readString(form.table_name).trim();

    if (!IDENTIFIER_PATTERN.test(tableName)) {
      plan.skipped.push({
        scope: 'business-table',
        detail: `form_def#${formId}（${formName}）table_name="${tableName}"`,
        reason: '表名不合法',
      });
    } else if (
      PROTECTED_TABLES.has(tableName) ||
      FLOW_RUNTIME_TABLES.includes(tableName) ||
      tableName.startsWith('sys_') ||
      tableName.startsWith('_harden_bak_')
    ) {
      plan.skipped.push({
        scope: 'business-table',
        detail: `form_def#${formId}（${formName}）table_name="${tableName}"`,
        reason: FLOW_RUNTIME_TABLES.includes(tableName)
          ? '流程运行数据表（由流程运行数据清理统一处理）'
          : '命中受保护的系统/元数据表',
      });
    } else if (!snapshot.tables.has(tableName.toLowerCase())) {
      plan.skipped.push({
        scope: 'business-table',
        detail: `form_def#${formId}（${formName}）table_name="${tableName}"`,
        reason: '物理表不存在',
      });
    } else {
      knownBusinessTables.add(tableName.toLowerCase());
      const rows = await queryCount(conn, `SELECT COUNT(*) FROM ${quoteIdentifier(tableName)}`);
      plan.businessTables.push({ formId, formName, tableName, rows });
    }

    const assignments = new Map<string, string>();
    const columns = {
      fields: parseJsonColumn(form.fields),
      layout: parseJsonColumn(form.layout),
      rule: parseJsonColumn(form.rule),
      buttons: parseJsonColumn(form.buttons),
    };
    for (const [column, parsed] of Object.entries(columns)) {
      if (!parsed.parsed) {
        plan.skipped.push({
          scope: 'definition-column',
          detail: `form_def#${formId}.${column}`,
          reason: 'JSON 解析失败，保持原值',
        });
      }
    }

    // ② 置空按钮 icon：表单按钮配置 + 布局/rule 内按钮节点（空串即无图标）
    let nextButtons = columns.buttons.value;
    let nextLayout = columns.layout.value;
    let nextRule = columns.rule.value;
    if (columns.buttons.parsed && nextButtons !== null) {
      const cleared = clearButtonArrayIcons(nextButtons);
      plan.icons.formButtons += cleared.cleared;
      nextButtons = cleared.value;
    }
    if (columns.layout.parsed && nextLayout !== null) {
      const cleared = clearFormNodeButtonIcons(nextLayout);
      plan.icons.formLayoutButtons += cleared.cleared;
      nextLayout = cleared.value;
    }
    if (columns.rule.parsed && nextRule !== null) {
      const cleared = clearFormNodeButtonIcons(nextRule);
      plan.icons.formLayoutButtons += cleared.cleared;
      nextRule = cleared.value;
    }

    // ③ 移除已废弃字段：fields 按自身类型剔除；layout/rule 按废弃节点与已移除字段引用剔除
    let nextFields = columns.fields.value;
    const removedNames = new Set<string>();
    if (columns.fields.parsed && Array.isArray(nextFields)) {
      const keptFields: unknown[] = [];
      for (const field of nextFields) {
        if (isPlainObject(field) && DEPRECATED_FIELD_TYPES.has(readString(field.type))) {
          removedNames.add(readString(field.name));
          continue;
        }
        keptFields.push(field);
      }
      if (removedNames.size > 0) {
        nextFields = keptFields;
        plan.deprecated.fieldsRemoved += removedNames.size;
        plan.deprecated.forms.push({ formId, name: formName, fields: [...removedNames].sort() });
      }
    }
    if (removedNames.size > 0) {
      collectDeprecatedFieldNames(nextRule, removedNames);
      collectDeprecatedFieldNames(nextLayout, removedNames);
    }
    if (columns.layout.parsed && nextLayout !== null) {
      const pruned = pruneDeprecatedNodes(nextLayout, removedNames);
      plan.deprecated.nodesRemoved += pruned.removed;
      if (pruned.removed > 0) {
        nextLayout = pruned.value;
      }
    }
    if (columns.rule.parsed && nextRule !== null) {
      const pruned = pruneDeprecatedNodes(nextRule, removedNames);
      plan.deprecated.nodesRemoved += pruned.removed;
      if (pruned.removed > 0) {
        nextRule = pruned.value;
      }
    }

    // 仅写回确实变化的列（引用变化即内容变化；未变化保持原引用，不产生 UPDATE）
    if (nextFields !== columns.fields.value) {
      assignments.set('fields', JSON.stringify(nextFields));
    }
    if (nextLayout !== columns.layout.value) {
      assignments.set('layout', JSON.stringify(nextLayout));
    }
    if (nextRule !== columns.rule.value) {
      assignments.set('rule', JSON.stringify(nextRule));
    }
    if (nextButtons !== columns.buttons.value) {
      assignments.set('buttons', JSON.stringify(nextButtons));
    }

    if (assignments.size > 0) {
      plan.updates.push({
        table: 'form_def',
        id: formId,
        assignments: [...assignments].map(([column, value]) => ({ column, value })),
      });
    }
  }

  for (const view of snapshot.views) {
    const viewId = readNumber(view.id);
    const buttons = parseJsonColumn(view.buttons);
    if (!buttons.parsed) {
      plan.skipped.push({
        scope: 'definition-column',
        detail: `view_def#${viewId}.buttons`,
        reason: 'JSON 解析失败，保持原值',
      });
      continue;
    }
    if (buttons.value === null) {
      continue;
    }
    const cleared = clearButtonArrayIcons(buttons.value);
    plan.icons.viewButtons += cleared.cleared;
    if (cleared.cleared > 0) {
      plan.updates.push({
        table: 'view_def',
        id: viewId,
        assignments: [{ column: 'buttons', value: JSON.stringify(cleared.value) }],
      });
    }
  }

  for (const flow of snapshot.flows) {
    const flowId = readNumber(flow.id);
    const definition = parseJsonColumn(flow.definition);
    if (!definition.parsed) {
      plan.skipped.push({
        scope: 'definition-column',
        detail: `flow_def#${flowId}.definition`,
        reason: 'JSON 解析失败，保持原值',
      });
      continue;
    }
    const cleared = clearFlowEdgeButtonIcons(definition.value);
    plan.icons.flowEdgeButtons += cleared.cleared;
    if (cleared.cleared > 0) {
      plan.updates.push({
        table: 'flow_def',
        id: flowId,
        assignments: [{ column: 'definition', value: JSON.stringify(cleared.value) }],
      });
    }
  }

  plan.untouchedTables = [...snapshot.tables]
    .filter((table) => table.startsWith('lc_form_') && !knownBusinessTables.has(table))
    .sort();

  plan.icons.total =
    plan.icons.viewButtons + plan.icons.formButtons + plan.icons.formLayoutButtons + plan.icons.flowEdgeButtons;
  plan.totals = {
    businessRows: plan.businessTables.reduce((sum, item) => sum + item.rows, 0),
    flowRuntimeRows: plan.flowRuntime.reduce((sum, item) => sum + item.rows, 0),
    icons: plan.icons.total,
    deprecatedFields: plan.deprecated.fieldsRemoved,
  };
  return plan;
}

function summarizePlan(plan: Plan): Record<string, unknown> {
  return {
    businessTables: plan.businessTables,
    flowRuntime: plan.flowRuntime,
    icons: plan.icons,
    deprecated: plan.deprecated,
    skipped: plan.skipped,
    untouchedTables: plan.untouchedTables,
    totals: plan.totals,
  };
}

function printHumanSummary(
  mode: 'plan' | 'apply',
  database: string,
  plan: Plan,
  counts: DefinitionSnapshot['counts'],
): void {
  const flowRuntimeDetail =
    plan.flowRuntime.length > 0
      ? plan.flowRuntime.map((item) => `${item.tableName}=${item.rows}`).join('、')
      : '（无流程运行数据表）';
  const lines = [
    `${LOG} 模式：${mode === 'apply' ? '执行（--apply）' : '仅计划（未传 --apply，不改库）'}；目标库：${database}`,
    `${LOG} 待清空业务表 ${plan.businessTables.length} 张 / 共 ${plan.totals.businessRows} 行；` +
      `待清空流程运行数据 ${plan.totals.flowRuntimeRows} 行（${flowRuntimeDetail}）；` +
      `待置空 icon ${plan.totals.icons} 个（视图 ${plan.icons.viewButtons} / 表单 ${plan.icons.formButtons} / 表单节点 ${plan.icons.formLayoutButtons} / 流程连线 ${plan.icons.flowEdgeButtons}）；` +
      `待移除废弃字段 ${plan.totals.deprecatedFields} 个（关联节点 ${plan.deprecated.nodesRemoved} 个）`,
    `${LOG} 保留：表单定义 ${counts.formDefs} / 视图定义 ${counts.viewDefs} / 流程定义 ${counts.flowDefs} / sys_file ${counts.sysFiles} / sys_button ${counts.sysButtons}`,
  ];
  for (const item of plan.skipped) {
    lines.push(`${LOG} 跳过：${item.detail}（${item.reason}）`);
  }
  if (plan.untouchedTables.length > 0) {
    lines.push(`${LOG} 未纳入清理（无表单定义引用）：${plan.untouchedTables.join(', ')}`);
  }
  process.stderr.write(`${lines.join('\n')}\n`);
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));

  // fail-closed：必须显式声明 LC_RUNTIME_ENV=development；未设置/空值不再回退为 development
  // （parseRuntimeEnv 对空值回退 development，生产机登录 shell 未导出该变量时会被放行）
  const rawRuntimeEnv = process.env.LC_RUNTIME_ENV;
  if (rawRuntimeEnv === undefined || rawRuntimeEnv.trim() === '') {
    process.stderr.write(
      `${LOG} 拒绝执行：未显式设置 LC_RUNTIME_ENV=development（fail-closed：未设置或空值不再回退为 development）。\n`,
    );
    return 2;
  }
  let runtimeEnv: string;
  try {
    runtimeEnv = parseRuntimeEnv(rawRuntimeEnv);
  } catch (error) {
    process.stderr.write(`${LOG} 拒绝执行：${(error as Error).message}\n`);
    return 2;
  }
  if (runtimeEnv !== 'development') {
    process.stderr.write(`${LOG} 拒绝执行：LC_RUNTIME_ENV="${runtimeEnv}"，本脚本仅允许 development 运行环境角色。\n`);
    return 2;
  }

  const host = process.env.MYSQL_HOST || '127.0.0.1';
  const isLocalHost = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (!isLocalHost && !args.allowRemote) {
    process.stderr.write(`${LOG} 拒绝执行：MYSQL_HOST="${host}" 非本机；如确需跨机清理请显式传 --allow-remote。\n`);
    return 2;
  }

  const database = args.database || process.env.MYSQL_DATABASE || 'LingCraft-OA';
  if (!DATABASE_NAME_PATTERN.test(database)) {
    process.stderr.write(`${LOG} 拒绝执行：非法的数据库名「${database}」。\n`);
    return 2;
  }
  const isIsolatedTestDb = ISOLATED_TEST_DB_PATTERN.test(database) || TICKET_TEST_DB_PATTERN.test(database);
  if (isIsolatedTestDb && !args.allowIsolatedTestDb) {
    process.stderr.write(
      `${LOG} 拒绝执行：目标库「${database}」匹配测试/隔离库名（*-test 或 lingcraft-oa-v<N>-t<NN>）；` +
        '如确为隔离验证，请显式传 --allow-isolated-test-db。\n',
    );
    return 2;
  }

  const config: MysqlConnectionConfig = {
    host,
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '123456',
    database,
  };

  const connection = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    charset: 'utf8mb4_unicode_ci',
    allowPublicKeyRetrieval: true,
    multipleStatements: false,
  });

  try {
    const snapshot = await readSnapshot(connection, config.database);
    const plan = await buildPlan(connection, snapshot);
    printHumanSummary(args.apply ? 'apply' : 'plan', config.database, plan, snapshot.counts);

    if (!args.apply) {
      process.stdout.write(
        `${JSON.stringify(
          {
            mode: 'plan',
            database: config.database,
            runtimeEnv,
            plan: summarizePlan(plan),
            preserved: snapshot.counts,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    const backupDir =
      args.backupDir || process.env.SCHEMA_BACKUP_DIR || path.join(os.tmpdir(), 'lingcraft-dev-clean-backups');
    let backup: { filePath: string; sizeBytes: number };
    try {
      backup = await backupDatabaseWithMysqldump(config, backupDir);
    } catch (error) {
      process.stderr.write(`${LOG} 安全快照失败，已中止（零改动）：${(error as Error).message}\n`);
      return 1;
    }
    process.stderr.write(`${LOG} mysqldump 快照完成：${backup.filePath}（${backup.sizeBytes} bytes）\n`);

    let businessRowsDeleted = 0;
    let flowRuntimeRowsDeleted = 0;
    const updatedRows = { form_def: 0, view_def: 0, flow_def: 0 };
    await connection.beginTransaction();
    try {
      // ④ 流程运行数据：按先子表后实例表的依赖顺序删除（flow_def 定义与连线配置不动）
      for (const table of plan.flowRuntime) {
        const [result] = await connection.query(`DELETE FROM ${quoteIdentifier(table.tableName)}`);
        flowRuntimeRowsDeleted += readNumber((result as { affectedRows?: unknown }).affectedRows);
      }
      for (const table of plan.businessTables) {
        const [result] = await connection.query(`DELETE FROM ${quoteIdentifier(table.tableName)}`);
        businessRowsDeleted += readNumber((result as { affectedRows?: unknown }).affectedRows);
      }
      for (const update of plan.updates) {
        const columns = update.assignments.map((item) => `${quoteIdentifier(item.column)} = ?`).join(', ');
        const params = [...update.assignments.map((item) => item.value), update.id];
        await connection.query(`UPDATE ${quoteIdentifier(update.table)} SET ${columns} WHERE \`id\` = ?`, params);
        updatedRows[update.table] += 1;
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      process.stderr.write(`${LOG} 清理失败已回滚（快照保留在 ${backup.filePath}）：${(error as Error).message}\n`);
      return 1;
    }

    const afterSnapshot = await readSnapshot(connection, config.database);
    const afterPlan = await buildPlan(connection, afterSnapshot);
    process.stderr.write(
      `${LOG} 清理完成：业务行删除 ${businessRowsDeleted}；流程运行数据删除 ${flowRuntimeRowsDeleted}；` +
        `icon 置空 ${plan.totals.icons}；废弃字段移除 ${plan.totals.deprecatedFields}；` +
        `剩余待清理（应为 0）：业务行 ${afterPlan.totals.businessRows} / 流程运行数据 ${afterPlan.totals.flowRuntimeRows} / ` +
        `icon ${afterPlan.totals.icons} / 废弃字段 ${afterPlan.totals.deprecatedFields}\n`,
    );
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: 'apply',
          database: config.database,
          runtimeEnv,
          backup,
          before: summarizePlan(plan),
          applied: {
            businessRowsDeleted,
            flowRuntimeRowsDeleted,
            iconsCleared: plan.totals.icons,
            deprecatedFieldsRemoved: plan.totals.deprecatedFields,
            deprecatedNodesRemoved: plan.deprecated.nodesRemoved,
            updatedRows,
          },
          after: summarizePlan(afterPlan),
          preserved: { before: snapshot.counts, after: afterSnapshot.counts },
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  } finally {
    await connection.end();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(`${LOG} 执行失败：${(error as Error).message}\n`);
    process.exitCode = 1;
  });
