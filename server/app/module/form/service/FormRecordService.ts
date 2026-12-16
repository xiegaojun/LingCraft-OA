import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import {
  isFieldValueEmpty,
  normalizeFieldValue,
  quoteIdentifier,
  requireRecordPayload,
  type FieldDefaultValue,
  type FormField,
} from '../lib/schema.ts';
import { formatDate, formatDateTime } from '../lib/time.ts';
import { FormDef } from '../model/FormDef.ts';
import { FormService, type FormItem } from './FormService.ts';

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

interface RawResult {
  rows?: Record<string, unknown>[];
  insertId?: number | string;
  affectedRows?: number;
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
      return JSON.stringify(value);
    default:
      return value;
  }
}

function convertRowValue(field: FormField, value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  switch (field.type) {
    case 'number': {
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
    case 'multiSelect': {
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
    default:
      return String(value);
  }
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

  /** 业务记录分页列表（排除软删），按创建时间倒序（同时间按 id 倒序） */
  async listRecords(rawFormId: unknown, query: { page?: unknown; pageSize?: unknown }): Promise<FormRecordPage> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const page = parsePositiveInt(query.page, DEFAULT_PAGE, Number.MAX_SAFE_INTEGER);
    const pageSize = parsePositiveInt(query.pageSize, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const table = quoteIdentifier(meta.tableName);

    const countResult = this.expectRows(await this.query(`SELECT COUNT(*) AS total FROM ${table} WHERE is_deleted = 0`));
    const total = Number(countResult[0]?.total ?? 0);
    const offset = (page - 1) * pageSize;
    const result = await this.query(
      `SELECT * FROM ${table} WHERE is_deleted = 0 ORDER BY created_at DESC, id DESC LIMIT ${pageSize} OFFSET ${offset}`,
    );
    const list = this.expectRows(result).map((row) => this.rowToRecord(meta, row));
    return { list, total, page, pageSize };
  }

  /** 业务记录详情（不存在或已软删返回 404） */
  async getRecord(rawFormId: unknown, rawRecordId: unknown): Promise<FormRecordItem> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const recordId = parseRecordId(rawRecordId);
    const row = await this.findRecordRowOrThrow(meta, recordId);
    return this.rowToRecord(meta, row);
  }

  /** 新增业务记录：按字段元数据校验/默认值填充，写入 created_by/at 与 updated_by/at（来自 JWT 用户） */
  async createRecord(rawFormId: unknown, input: unknown, userId: number): Promise<FormRecordItem> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const payload = requireRecordPayload(input);

    const params: unknown[] = [];
    for (const field of meta.fields) {
      if (field.hidden) {
        // 隐藏/停用字段不接受输入：不校验、不套用默认值，新记录该列为 NULL（物理列仍保留）
        params.push(null);
        continue;
      }
      const raw = payload[field.name];
      const value = normalizeFieldValue(field, raw === undefined ? field.defaultValue : raw);
      if (field.required && isFieldValueEmpty(field, value)) {
        throw new ApiError(400, `字段「${field.label}」为必填项`);
      }
      params.push(toDbParam(field, value));
    }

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
      `INSERT INTO ${quoteIdentifier(meta.tableName)} (${columns.join(', ')}) ` +
      `VALUES (${values.join(', ')})`;
    const result = await this.query(sql, [...params, userId, userId]);
    const insertId = Number(result.insertId);
    if (!Number.isInteger(insertId) || insertId <= 0) {
      throw new Error('创建业务记录失败：未获取到记录 id');
    }
    return this.getRecord(Number(meta.id), insertId);
  }

  /** 更新业务记录（部分字段更新）：校验必填与类型，维护 updated_by/at */
  async updateRecord(
    rawFormId: unknown,
    rawRecordId: unknown,
    input: unknown,
    userId: number,
  ): Promise<FormRecordItem> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const recordId = parseRecordId(rawRecordId);
    const payload = requireRecordPayload(input);
    await this.findRecordRowOrThrow(meta, recordId);

    const sets: string[] = [];
    const params: unknown[] = [];
    for (const field of meta.fields) {
      if (field.hidden) {
        // 隐藏/停用字段不接受输入：忽略提交值，保留列中的历史数据
        continue;
      }
      if (!(field.name in payload) || payload[field.name] === undefined) {
        continue;
      }
      const value = normalizeFieldValue(field, payload[field.name]);
      if (field.required && isFieldValueEmpty(field, value)) {
        throw new ApiError(400, `字段「${field.label}」为必填项`);
      }
      sets.push(`${quoteIdentifier(field.name)} = ?`);
      params.push(toDbParam(field, value));
    }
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
    await this.findRecordRowOrThrow(meta, recordId);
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

  private expectRows(result: RawResult): Record<string, unknown>[] {
    return Array.isArray(result?.rows) ? result.rows : [];
  }

  private async query(sql: string, params: unknown[] = []): Promise<RawResult> {
    const rawQuery = this.FormDef.query.bind(this.FormDef) as (
      query: string,
      values?: unknown[],
      options?: { model?: unknown },
    ) => Promise<unknown>;
    // model: null 关闭 Leoric 的行实例化，确保拿到数据库原始列名（created_at 等）
    const result = (await rawQuery(sql, params, { model: null })) as RawResult;
    return result ?? {};
  }
}
