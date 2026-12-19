import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isFieldHiddenByControl } from '../../../lib/condition_value.ts';
import { rawQuery, type RawQueryResult } from '../../../lib/raw_query.ts';
import { SysUser } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import {
  isFieldValueEmpty,
  normalizeFieldValue,
  quoteIdentifier,
  requireRecordPayload,
  type FieldDefaultValue,
  type FormField,
} from '../lib/schema.ts';
import { formatDate, formatDateTime } from '../lib/time.ts';
import { deriveRecordTitle } from '../lib/record-title.ts';
import { buildFilterClauses, normalizeRecordFilters } from '../lib/record-query.ts';
import { FormDef } from '../model/FormDef.ts';
import { FormService, type FormItem } from './FormService.ts';
import { SerialService } from './SerialService.ts';

export interface FormRecordItem {
  id: number;
  createdBy: number | null;
  createdAt: string | null;
  updatedBy: number | null;
  updatedAt: string | null;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
}

export interface FormRecordPage {
  list: FormRecordItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 组合查询（视图 join 数据源）的 LEFT JOIN 描述：主表单关联字段 → 被关联表单及其需要带出的字段 */
export interface RecordQueryJoin {
  relationField: FormField;
  targetMeta: FormItem;
  fields: FormField[];
}

interface JoinedColumnBinding {
  /** 记录响应中的合成键：`relationField.targetField` */
  recordKey: string;
  /** SELECT 中带出列的别名（避免与主表列名冲突） */
  alias: string;
  field: FormField;
}

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function parseRecordId(rawId: unknown): number {
  const id = typeof rawId === 'number' ? rawId : Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(404, '记录不存在');
  }
  return id;
}

function parsePositiveInt(raw: unknown, fallback: number, max: number): number {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new ApiError(400, '分页参数不合法');
  }
  return value;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toDbParam(field: FormField, value: FieldDefaultValue): unknown {
  if (value === null) {
    return null;
  }
  switch (field.type) {
    case 'switch':
      return value ? 1 : 0;
    case 'checkbox':
    case 'multiSelect':
    case 'timeRange':
    case 'dateRange':
    case 'cascader':
    case 'transfer':
    case 'tree':
    case 'upload':
      return JSON.stringify(value);
    case 'userPicker':
    case 'deptPicker':
      return field.multiple ? JSON.stringify(value) : value;
    case 'rolePicker':
      return JSON.stringify(value);
    case 'subform':
      return JSON.stringify(value);
    default:
      return value;
  }
}

/** 按字段元数据把 JSON 数组列转为数字 ID 数组（容忍非法/空值 → 空数组） */
function parseIdArray(value: unknown): number[] {
  let raw: unknown = value;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) {
    return [];
  }
  const ids: number[] = [];
  for (const item of raw) {
    const id = Number(item);
    if (Number.isFinite(id) && id > 0) {
      ids.push(id);
    }
  }
  return ids;
}

function convertRowValue(field: FormField, value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  switch (field.type) {
    case 'number':
    case 'rate':
    case 'slider': {
      const num = Number(value);
      return Number.isFinite(num) ? num : null;
    }
    case 'switch': {
      if (typeof value === 'boolean') {
        return value;
      }
      return Boolean(Number(value));
    }
    case 'checkbox':
    case 'multiSelect':
    case 'timeRange':
    case 'dateRange':
    case 'cascader':
    case 'transfer':
    case 'tree':
    case 'upload': {
      if (Array.isArray(value)) {
        return value;
      }
      if (typeof value === 'string') {
        try {
          const parsed = JSON.parse(value) as unknown;
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      }
      return [];
    }
    case 'date':
      return formatDate(value);
    case 'datetime':
      return formatDateTime(value);
    case 'userSelect':
    case 'deptSelect':
    case 'relation':
      return toNullableNumber(value);
    case 'userPicker':
    case 'deptPicker':
      return field.multiple ? parseIdArray(value) : toNullableNumber(value);
    case 'rolePicker':
      return parseIdArray(value);
    case 'serial':
      return String(value);
    case 'subform': {
      let raw: unknown = value;
      if (typeof raw === 'string') {
        try {
          raw = JSON.parse(raw) as unknown;
        } catch {
          return [];
        }
      }
      if (!Array.isArray(raw)) {
        return [];
      }
      return raw.map((row) =>
        row && typeof row === 'object' && !Array.isArray(row) ? { ...(row as Record<string, unknown>) } : {},
      );
    }
    default:
      return String(value);
  }
}

/**
 * 业务组件显示名称在记录响应中的附加键：
 * - 用户/部门单值选择（userSelect/deptSelect）与单选弹窗选择器为 `<列名>Name`；
 * - 多选弹窗选择器（userPicker/deptPicker 多选、rolePicker）为 `<列名>Names`（名称数组，与 ID 顺序一致）；
 * - 关联表单为 `<列名>Title`。
 */
export function businessDisplayKey(field: FormField): string {
  if (field.type === 'relation') {
    return `${field.name}Title`;
  }
  if (field.type === 'rolePicker' || ((field.type === 'userPicker' || field.type === 'deptPicker') && field.multiple)) {
    return `${field.name}Names`;
  }
  return `${field.name}Name`;
}

/**
 * 业务记录服务：通过参数化 SQL 读写表单对应的业务表（表名/列名来自已校验的表单元数据）。
 * 记录列表默认排除软删（is_deleted = 1）；新增/更新维护 created_by/at、updated_by/at。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class FormRecordService {
  @Inject()
  private readonly FormDef: typeof FormDef;

  @Inject()
  private readonly formService: FormService;

  @Inject()
  private readonly SysUser: typeof SysUser;

  @Inject()
  private readonly SysDept: typeof SysDept;

  @Inject()
  private readonly serialService: SerialService;

  /** 业务记录分页列表（排除软删），按创建时间倒序（同时间按 id 倒序） */
  async listRecords(rawFormId: unknown, query: { page?: unknown; pageSize?: unknown }): Promise<FormRecordPage> {
    return this.queryRecords(rawFormId, { page: query.page, pageSize: query.pageSize });
  }

  /**
   * 业务记录分页查询（排除软删），支持结构化筛选（字段白名单校验 + 参数化 SQL，多条件 AND）：
   * 默认按创建时间倒序（同时间按 id 倒序）；pageSize 未传时使用 defaultPageSize（视图配置的分页大小）。
   * joins：可选 LEFT JOIN 描述（视图组合多个表单）：主表别名 m，被关联表按 j0/j1… 以 `target.id = m.<关联字段>`
   * 且 `target.is_deleted = 0` 关联；被关联字段以合成键 `relationField.targetField` 返回并可用于筛选（白名单 + 参数化）。
   */
  async queryRecords(
    rawFormId: unknown,
    query: {
      page?: unknown;
      pageSize?: unknown;
      defaultPageSize?: number;
      filters?: unknown;
      joins?: RecordQueryJoin[];
    } = {},
  ): Promise<FormRecordPage> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const page = parsePositiveInt(query.page, DEFAULT_PAGE, Number.MAX_SAFE_INTEGER);
    const pageSize = parsePositiveInt(query.pageSize, query.defaultPageSize ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const table = quoteIdentifier(meta.tableName);

    const joinClauses: string[] = [];
    const joinSelects: string[] = [];
    const joinedBindings: JoinedColumnBinding[] = [];
    const filterColumns = new Map<string, string>();
    const addressableFields: FormField[] = [...meta.fields];
    for (const field of meta.fields) {
      filterColumns.set(field.name, `m.${quoteIdentifier(field.name)}`);
    }
    (query.joins ?? []).forEach((join, joinIndex) => {
      const tableAlias = `j${joinIndex}`;
      joinClauses.push(
        `LEFT JOIN ${quoteIdentifier(join.targetMeta.tableName)} ${tableAlias} ` +
          `ON ${tableAlias}.id = m.${quoteIdentifier(join.relationField.name)} AND ${tableAlias}.is_deleted = 0`,
      );
      join.fields.forEach((targetField, fieldIndex) => {
        const columnAlias = `__j${joinIndex}_${fieldIndex}`;
        joinSelects.push(`${tableAlias}.${quoteIdentifier(targetField.name)} AS ${quoteIdentifier(columnAlias)}`);
        const recordKey = `${join.relationField.name}.${targetField.name}`;
        addressableFields.push({
          ...targetField,
          name: recordKey,
          label: `${join.relationField.label} / ${targetField.label}`,
        });
        filterColumns.set(recordKey, `${tableAlias}.${quoteIdentifier(targetField.name)}`);
        joinedBindings.push({ recordKey, alias: columnAlias, field: targetField });
      });
    });

    const filters = normalizeRecordFilters(query.filters, addressableFields, (field) => {
      const column = filterColumns.get(field.name);
      if (!column) {
        throw new ApiError(400, `不支持的筛选字段「${field.name}」`);
      }
      return column;
    });
    const filterSql = buildFilterClauses(filters);
    const where = filterSql.sql ? `m.is_deleted = 0 AND ${filterSql.sql}` : 'm.is_deleted = 0';
    const fromSql = `${table} m${joinClauses.length > 0 ? ` ${joinClauses.join(' ')}` : ''}`;

    const countResult = this.expectRows(
      await this.query(`SELECT COUNT(*) AS total FROM ${fromSql} WHERE ${where}`, filterSql.params),
    );
    const total = Number(countResult[0]?.total ?? 0);
    const offset = (page - 1) * pageSize;
    const selectColumns = joinSelects.length > 0 ? `m.*, ${joinSelects.join(', ')}` : 'm.*';
    const result = await this.query(
      `SELECT ${selectColumns} FROM ${fromSql} WHERE ${where} ORDER BY m.created_at DESC, m.id DESC LIMIT ${pageSize} OFFSET ${offset}`,
      filterSql.params,
    );
    const rows = this.expectRows(result);
    const list = await this.rowsToRecords(meta, rows);
    if (joinedBindings.length > 0) {
      // 组合列按被关联字段类型转换（与主表字段一致：选项保持原值、数字/日期格式化、多选反序列化等）
      rows.forEach((row, index) => {
        const record = list[index];
        for (const binding of joinedBindings) {
          record[binding.recordKey] = convertRowValue(binding.field, row[binding.alias]);
        }
      });
    }
    return { list, total, page, pageSize };
  }

  /** 业务记录详情（不存在或已软删返回 404） */
  async getRecord(rawFormId: unknown, rawRecordId: unknown): Promise<FormRecordItem> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const recordId = parseRecordId(rawRecordId);
    const row = await this.findRecordRowOrThrow(meta, recordId);
    const [record] = await this.rowsToRecords(meta, [row]);
    return record;
  }

  /**
   * 新增业务记录：按字段元数据校验/默认值填充，写入 created_by/at 与 updated_by/at（来自 JWT 用户）。
   * options.draft 为 true 时为草稿保存：跳过必填校验，记录 flow_status 保持 none。
   */
  async createRecord(
    rawFormId: unknown,
    input: unknown,
    userId: number,
    options: { draft?: boolean } = {},
  ): Promise<FormRecordItem> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const payload = requireRecordPayload(input);

    const fieldValues: FieldDefaultValue[] = [];
    const merged: Record<string, unknown> = {};
    for (const field of meta.fields) {
      if (field.hidden) {
        // 隐藏/停用字段不接受输入：不校验、不套用默认值，新记录该列为 NULL（物理列仍保留）
        fieldValues.push(null);
        merged[field.name] = null;
        continue;
      }
      if (field.type === 'serial') {
        // 流水号由后端在新增记录时生成（见下方），入参忽略
        fieldValues.push(null);
        merged[field.name] = null;
        continue;
      }
      const raw = payload[field.name];
      const value = normalizeFieldValue(field, raw === undefined ? field.defaultValue : raw, {
        skipRequired: options.draft === true,
      });
      fieldValues.push(value);
      merged[field.name] = value;
    }
    if (!options.draft) {
      for (let index = 0; index < meta.fields.length; index += 1) {
        const field = meta.fields[index];
        if (field.hidden || field.type === 'serial' || !field.required) {
          continue;
        }
        if (!isFieldValueEmpty(field, fieldValues[index])) {
          continue;
        }
        // 联动隐藏（control.show 不满足）的字段跳过必填校验：运行时隐藏字段不参与提交，与前端语义一致
        if (isFieldHiddenByControl(field, merged)) {
          continue;
        }
        throw new ApiError(400, `字段「${field.label}」为必填项`);
      }
    }
    await this.assertBusinessReferences(meta.fields, fieldValues, null);

    // 流水号：全部非流水字段校验通过后，由后端按「前缀 + 日期 + 当日补零序号」生成
    for (let index = 0; index < meta.fields.length; index += 1) {
      const field = meta.fields[index];
      if (field.hidden || field.type !== 'serial') {
        continue;
      }
      fieldValues[index] = await this.serialService.generateSerial(
        Number(meta.id),
        field.name,
        field.serialPrefix ?? '',
      );
    }

    const params = meta.fields.map((field, index) => toDbParam(field, fieldValues[index]));

    const fieldColumns = meta.fields.map((field) => quoteIdentifier(field.name));
    const placeholders = meta.fields.map(() => '?');
    const columns = [
      ...fieldColumns,
      '`created_by`',
      '`created_at`',
      '`updated_by`',
      '`updated_at`',
      '`is_deleted`',
      '`flow_status`',
      '`flow_instance_id`',
    ];
    const values = [...placeholders, '?', 'NOW()', '?', 'NOW()', '0', "'none'", 'NULL'];
    const sql =
      `INSERT INTO ${quoteIdentifier(meta.tableName)} (${columns.join(', ')}) ` + `VALUES (${values.join(', ')})`;
    const result = await this.query(sql, [...params, userId, userId]);
    const insertId = Number(result.insertId);
    if (!Number.isInteger(insertId) || insertId <= 0) {
      throw new Error('创建业务记录失败：未获取到记录 id');
    }
    return this.getRecord(Number(meta.id), insertId);
  }

  /** 更新业务记录（部分字段更新）：校验必填与类型，维护 updated_by/at；草稿保存（options.draft）跳过必填校验 */
  async updateRecord(
    rawFormId: unknown,
    rawRecordId: unknown,
    input: unknown,
    userId: number,
    options: { draft?: boolean } = {},
  ): Promise<FormRecordItem> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const recordId = parseRecordId(rawRecordId);
    const payload = requireRecordPayload(input);
    const existingRow = await this.findRecordRowOrThrow(meta, recordId);
    // 审批期间表单字段只读：记录处于 pending 时拒绝更新；审批通过或被驳回（rejected）/ 已撤回（withdrawn）后可编辑并重新提交审批
    if (String(existingRow.flow_status ?? 'none') === 'pending') {
      throw new ApiError(400, '记录正在审批中，审批期间表单字段只读，不可修改');
    }

    const sets: string[] = [];
    const params: unknown[] = [];
    const nextValues: FieldDefaultValue[] = meta.fields.map(() => null);
    // 合并后的字段值（提交值 + 库中现值）：用于联动条件求值（control.show 隐藏的必填字段跳过必填校验）
    const merged: Record<string, unknown> = {};
    for (let index = 0; index < meta.fields.length; index += 1) {
      const field = meta.fields[index];
      if (field.hidden) {
        // 隐藏/停用字段不接受输入：忽略提交值，保留列中的历史数据
        merged[field.name] = convertRowValue(field, existingRow[field.name]);
        continue;
      }
      if (field.type === 'serial') {
        // 流水号由后端生成后不可修改：忽略提交值
        merged[field.name] = convertRowValue(field, existingRow[field.name]);
        continue;
      }
      if (!(field.name in payload) || payload[field.name] === undefined) {
        // 部分字段更新：未提交字段保留库中现值
        merged[field.name] = convertRowValue(field, existingRow[field.name]);
        continue;
      }
      const value = normalizeFieldValue(field, payload[field.name], { skipRequired: options.draft === true });
      merged[field.name] = value;
      nextValues[index] = value;
      sets.push(`${quoteIdentifier(field.name)} = ?`);
      params.push(toDbParam(field, value));
    }
    if (!options.draft) {
      for (let index = 0; index < meta.fields.length; index += 1) {
        const field = meta.fields[index];
        if (field.hidden || field.type === 'serial' || !field.required) {
          continue;
        }
        if (!isFieldValueEmpty(field, merged[field.name])) {
          continue;
        }
        // 联动隐藏（control.show 不满足）的字段跳过必填校验：运行时隐藏字段不参与提交，与前端语义一致
        if (isFieldHiddenByControl(field, merged)) {
          continue;
        }
        throw new ApiError(400, `字段「${field.label}」为必填项`);
      }
    }
    await this.assertBusinessReferences(meta.fields, nextValues, existingRow);
    sets.push('`updated_by` = ?', '`updated_at` = NOW()');
    params.push(userId, recordId);

    await this.query(
      `UPDATE ${quoteIdentifier(meta.tableName)} SET ${sets.join(', ')} WHERE id = ? AND is_deleted = 0`,
      params,
    );
    return this.getRecord(Number(meta.id), recordId);
  }

  /** 软删业务记录：置 is_deleted = 1 并维护 updated_by/at */
  async deleteRecord(rawFormId: unknown, rawRecordId: unknown, userId: number): Promise<void> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const recordId = parseRecordId(rawRecordId);
    const row = await this.findRecordRowOrThrow(meta, recordId);
    if (String(row.flow_status ?? 'none') === 'pending') {
      throw new ApiError(400, '记录正在审批中，不可删除');
    }
    await this.query(
      `UPDATE ${quoteIdentifier(meta.tableName)} SET is_deleted = 1, updated_by = ?, updated_at = NOW() WHERE id = ? AND is_deleted = 0`,
      [userId, recordId],
    );
  }

  private async findRecordRowOrThrow(meta: FormItem, recordId: number): Promise<Record<string, unknown>> {
    const result = await this.query(
      `SELECT * FROM ${quoteIdentifier(meta.tableName)} WHERE id = ? AND is_deleted = 0 LIMIT 1`,
      [recordId],
    );
    const rows = this.expectRows(result);
    if (rows.length === 0) {
      throw new ApiError(404, '记录不存在');
    }
    return rows[0];
  }

  private rowToRecord(meta: FormItem, row: Record<string, unknown>): FormRecordItem {
    const record: FormRecordItem = {
      id: Number(row.id),
      createdBy: toNullableNumber(row.created_by),
      createdAt: formatDateTime(row.created_at),
      updatedBy: toNullableNumber(row.updated_by),
      updatedAt: formatDateTime(row.updated_at),
      flowStatus: row.flow_status === null || row.flow_status === undefined ? 'none' : String(row.flow_status),
      flowInstanceId: toNullableNumber(row.flow_instance_id),
    };
    for (const field of meta.fields) {
      record[field.name] = convertRowValue(field, row[field.name]);
    }
    return record;
  }

  /**
   * 行 → 记录响应：在字段值之外解析业务组件显示名称：
   * - 用户选择/单选用户弹窗 `<列名>Name`：用户姓名（用户已删除则为 null）；
   * - 部门选择/单选部门弹窗 `<列名>Name`：部门名称（部门已删除则为 null）；
   * - 多选弹窗选择器 `<列名>Names`：名称数组（与 ID 顺序一致，已删除的目标跳过）；
   * - 关联表单 `<列名>Title`：目标记录标题（目标记录/目标表单不存在则为 null）。
   */
  private async rowsToRecords(meta: FormItem, rows: Record<string, unknown>[]): Promise<FormRecordItem[]> {
    const records = rows.map((row) => this.rowToRecord(meta, row));
    const userFields = meta.fields.filter(
      (field) => field.type === 'userSelect' || (field.type === 'userPicker' && !field.multiple),
    );
    const deptFields = meta.fields.filter(
      (field) => field.type === 'deptSelect' || (field.type === 'deptPicker' && !field.multiple),
    );
    const multiUserFields = meta.fields.filter((field) => field.type === 'userPicker' && field.multiple === true);
    const multiDeptFields = meta.fields.filter((field) => field.type === 'deptPicker' && field.multiple === true);
    const roleFields = meta.fields.filter((field) => field.type === 'rolePicker');
    const relationFields = meta.fields.filter((field) => field.type === 'relation');
    const hasAny =
      userFields.length > 0 ||
      deptFields.length > 0 ||
      multiUserFields.length > 0 ||
      multiDeptFields.length > 0 ||
      roleFields.length > 0 ||
      relationFields.length > 0;
    if (records.length === 0 || !hasAny) {
      return records;
    }

    const userIds = this.collectIds(records, [...userFields, ...multiUserFields]);
    const deptIds = this.collectIds(records, [...deptFields, ...multiDeptFields]);
    const roleIds = this.collectIds(records, roleFields);
    const userNames = userIds.size > 0 ? await this.lookupNameMap('sys_user', userIds) : new Map<number, string>();
    const deptNames = deptIds.size > 0 ? await this.lookupNameMap('sys_dept', deptIds) : new Map<number, string>();
    const roleNames = roleIds.size > 0 ? await this.lookupNameMap('sys_role', roleIds) : new Map<number, string>();

    for (const field of userFields) {
      for (const record of records) {
        const id = record[field.name];
        record[businessDisplayKey(field)] = typeof id === 'number' ? (userNames.get(id) ?? null) : null;
      }
    }
    for (const field of deptFields) {
      for (const record of records) {
        const id = record[field.name];
        record[businessDisplayKey(field)] = typeof id === 'number' ? (deptNames.get(id) ?? null) : null;
      }
    }
    const assignNames = (fields: FormField[], names: Map<number, string>): void => {
      for (const field of fields) {
        for (const record of records) {
          const ids = Array.isArray(record[field.name]) ? (record[field.name] as number[]) : [];
          record[businessDisplayKey(field)] = ids
            .map((id) => names.get(id))
            .filter((name): name is string => typeof name === 'string');
        }
      }
    };
    assignNames(multiUserFields, userNames);
    assignNames(multiDeptFields, deptNames);
    assignNames(roleFields, roleNames);
    for (const field of relationFields) {
      const titles = await this.resolveRelationTitles(field, records);
      for (const record of records) {
        const id = record[field.name];
        record[businessDisplayKey(field)] = typeof id === 'number' ? (titles.get(id) ?? null) : null;
      }
    }
    return records;
  }

  private collectIds(records: FormRecordItem[], fields: FormField[]): Set<number> {
    const ids = new Set<number>();
    for (const field of fields) {
      for (const record of records) {
        const value = record[field.name];
        if (typeof value === 'number') {
          ids.add(value);
        } else if (Array.isArray(value)) {
          for (const item of value) {
            if (typeof item === 'number') {
              ids.add(item);
            }
          }
        }
      }
    }
    return ids;
  }

  /** 批量查询 id → name（sys_user / sys_dept / sys_role 元数据表） */
  private async lookupNameMap(
    table: 'sys_user' | 'sys_dept' | 'sys_role',
    ids: Set<number>,
  ): Promise<Map<number, string>> {
    const list = [...ids];
    const placeholders = list.map(() => '?').join(', ');
    const result = await this.query(
      `SELECT id, name FROM ${quoteIdentifier(table)} WHERE id IN (${placeholders})`,
      list,
    );
    const map = new Map<number, string>();
    for (const row of this.expectRows(result)) {
      map.set(Number(row.id), String(row.name));
    }
    return map;
  }

  /** 解析关联表单字段的目标记录标题（目标表单/目标记录不存在或已删除 → 无标题，返回 null） */
  protected async resolveRelationTitles(field: FormField, records: FormRecordItem[]): Promise<Map<number, string>> {
    const titles = new Map<number, string>();
    const ids = new Set<number>();
    for (const record of records) {
      const value = record[field.name];
      if (typeof value === 'number') {
        ids.add(value);
      }
    }
    if (ids.size === 0 || !field.targetFormId) {
      return titles;
    }
    const targetDef = await this.FormDef.findOne({ id: field.targetFormId });
    if (!targetDef || targetDef.isDeleted) {
      return titles;
    }
    const targetMeta = this.formService.toFormItem(targetDef);
    const list = [...ids];
    const placeholders = list.map(() => '?').join(', ');
    const result = await this.query(
      `SELECT * FROM ${quoteIdentifier(targetMeta.tableName)} WHERE id IN (${placeholders}) AND is_deleted = 0`,
      list,
    );
    for (const row of this.expectRows(result)) {
      const id = Number(row.id);
      titles.set(id, deriveRecordTitle(targetMeta.fields, row, id));
    }
    return titles;
  }

  /**
   * 业务组件引用校验（仅校验本次提交的非空值；更新时与库中现值相同则跳过，避免历史失效引用阻塞其它字段更新）：
   * - 用户选择 / 用户弹窗选择器：用户必须存在且处于启用状态；
   * - 部门选择 / 部门弹窗选择器：部门必须存在；
   * - 角色弹窗选择器：角色必须存在；
   * - 关联表单：目标表单存在且未软删、目标记录存在且未软删。
   */
  private async assertBusinessReferences(
    fields: FormField[],
    values: FieldDefaultValue[],
    existingRow: Record<string, unknown> | null,
  ): Promise<void> {
    for (let index = 0; index < fields.length; index += 1) {
      const field = fields[index];
      const value = values[index];
      if (value === null || value === undefined) {
        continue;
      }
      if (existingRow && this.sameBusinessValue(field, existingRow, value)) {
        continue;
      }
      const ids = Array.isArray(value) ? value.map((item) => Number(item)) : [Number(value)];
      switch (field.type) {
        case 'userSelect':
        case 'userPicker': {
          for (const userId of ids) {
            const user = await this.SysUser.findOne({ id: userId });
            if (!user) {
              throw new ApiError(400, `字段「${field.label}」选择的用户不存在`);
            }
            if (user.status !== 'enabled') {
              throw new ApiError(400, `字段「${field.label}」选择的用户已停用`);
            }
          }
          break;
        }
        case 'deptSelect':
        case 'deptPicker': {
          for (const deptId of ids) {
            const dept = await this.SysDept.findOne({ id: deptId });
            if (!dept) {
              throw new ApiError(400, `字段「${field.label}」选择的部门不存在`);
            }
          }
          break;
        }
        case 'rolePicker': {
          for (const roleId of ids) {
            const rows = this.expectRows(await this.query('SELECT id FROM `sys_role` WHERE id = ? LIMIT 1', [roleId]));
            if (rows.length === 0) {
              throw new ApiError(400, `字段「${field.label}」选择的角色不存在`);
            }
          }
          break;
        }
        case 'relation': {
          const targetId = field.targetFormId;
          const targetDef = targetId ? await this.FormDef.findOne({ id: targetId }) : null;
          if (!targetDef || targetDef.isDeleted) {
            throw new ApiError(400, `字段「${field.label}」关联的目标表单不存在`);
          }
          const targetMeta = this.formService.toFormItem(targetDef);
          const rows = this.expectRows(
            await this.query(
              `SELECT id FROM ${quoteIdentifier(targetMeta.tableName)} WHERE id = ? AND is_deleted = 0 LIMIT 1`,
              [ids[0]],
            ),
          );
          if (rows.length === 0) {
            throw new ApiError(400, `字段「${field.label}」关联的记录不存在`);
          }
          break;
        }
        default:
          break;
      }
    }
  }

  /** 本次提交值与库中现值是否一致（单值为数字、多选为 ID 数组；一致则跳过引用校验） */
  private sameBusinessValue(field: FormField, existingRow: Record<string, unknown>, value: FieldDefaultValue): boolean {
    const existing = convertRowValue(field, existingRow[field.name]);
    if (Array.isArray(value)) {
      return Array.isArray(existing) && JSON.stringify(existing) === JSON.stringify(value);
    }
    return typeof existing === 'number' && existing === value;
  }

  private expectRows(result: RawQueryResult): Record<string, unknown>[] {
    return Array.isArray(result?.rows) ? result.rows : [];
  }

  private async query(sql: string, params: unknown[] = []): Promise<RawQueryResult> {
    return rawQuery(this.FormDef, sql, params);
  }
}
