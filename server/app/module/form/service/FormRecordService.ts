import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isFieldHiddenByControl } from '../../../lib/condition_value.ts';
import { isMissingTableError } from '../../../lib/db_errors.ts';
import { rawQuery, rawQueryRows, type RawQueryResult } from '../../../lib/raw_query.ts';
import { parseTableSort } from '../../../lib/table_sort.ts';
import { SysUser } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import { DataPermissionService, type DataPermissionSubject } from '../../perm/service/DataPermissionService.ts';
import {
  IDENTIFIER_PATTERN,
  isFieldValueEmpty,
  normalizeFieldValue,
  quoteIdentifier,
  requireRecordPayload,
  type FieldDefaultValue,
  type FormField,
} from '../lib/schema.ts';
import { formatDate, formatDateTime } from '../lib/time.ts';
import { deriveRecordTitle } from '../lib/record-title.ts';
import {
  businessDisplayKey,
  derivedDisplayFieldSpecs,
  isSortableFormFieldType,
  systemFormFields,
  VIEW_SYSTEM_FIELDS,
  type DerivedFieldSpec,
  type SystemFieldDef,
} from '../lib/display-fields.ts';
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

/** 导入行入参：row 为 Excel 实际行号，values 为字段列名 → 已转换的原始值 */
export interface RecordImportEntry {
  row: number;
  values: Record<string, unknown>;
}

export interface RecordImportRowError {
  row: number;
  message: string;
}

export interface RecordImportResult {
  total: number;
  imported: number;
  errors: RecordImportRowError[];
}

/**
 * 组合查询（视图 join 数据源）的 LEFT JOIN 描述：
 * - 旧组合视图：经主表单关联表单字段自动 JOIN（prefix=关联字段名，leftField=关联字段，rightField='id'）；
 * - 显式关联：主表字段 = 被关联表字段任意等值 LEFT JOIN（prefix=别名，leftField/rightField 为连接列）。
 */
export interface RecordQueryJoin {
  /** 记录键前缀（旧组合视图=关联字段名；显式关联=别名），带出键为 `<prefix>.<key>` */
  prefix: string;
  /** 展示标签前缀（旧组合视图=关联字段标签；显式关联=别名） */
  label: string;
  targetMeta: FormItem;
  /** 主表连接列名（物理列） */
  leftField: string;
  /** 被关联表连接列名（物理列） */
  rightField: string;
  /** 需要带出的被关联表业务字段 */
  fields: FormField[];
  /** 需要带出的被关联表派生显示字段（`<列名>Name` / `<列名>Names` / `<列名>Title`） */
  derived?: DerivedFieldSpec[];
  /** 需要带出的被关联表系统字段 */
  system?: SystemFieldDef[];
}

interface JoinedColumnBinding {
  /** 记录响应中的合成键：`<prefix>.<key>` */
  recordKey: string;
  /** SELECT 中带出列的别名（避免与主表列名冲突） */
  alias: string;
  kind: 'field' | 'system';
  field: FormField;
}

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 10;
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

/** 弹窗选择器是否多选：角色默认多选（显式 multiple=false 为单选），用户/部门默认单选（显式 true 为多选） */
function pickerMultipleOf(field: Pick<FormField, 'type' | 'multiple'>): boolean {
  return field.type === 'rolePicker' ? field.multiple !== false : field.multiple === true;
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
    case 'city':
    case 'tdtMap':
      return JSON.stringify(value);
    case 'userPicker':
    case 'deptPicker':
    case 'rolePicker':
      return pickerMultipleOf(field) ? JSON.stringify(value) : value;
    case 'dataSelect':
      return field.multiple ? JSON.stringify(value) : value;
    case 'dataTable':
    case 'vxeTable':
      return JSON.stringify(value);
    case 'subform':
    case 'tableForm':
    case 'tableFormPro':
    case 'nestedTableForm':
    case 'nestedSubTableForm':
    case 'infiniteTableForm':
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
    case 'rolePicker':
      return pickerMultipleOf(field) ? parseIdArray(value) : toNullableNumber(value);
    case 'serial':
      return String(value);
    case 'city':
    case 'tdtMap': {
      let raw: unknown = value;
      if (typeof raw === 'string') {
        try {
          raw = JSON.parse(raw) as unknown;
        } catch {
          return null;
        }
      }
      return raw ?? null;
    }
    case 'dataTable':
    case 'vxeTable': {
      let raw: unknown = value;
      if (typeof raw === 'string') {
        try {
          raw = JSON.parse(raw) as unknown;
        } catch {
          return [];
        }
      }
      return Array.isArray(raw) ? raw : [];
    }
    case 'dataSelect': {
      if (!field.multiple) {
        return String(value);
      }
      let raw: unknown = value;
      if (typeof raw === 'string') {
        try {
          raw = JSON.parse(raw) as unknown;
        } catch {
          return [];
        }
      }
      return Array.isArray(raw) ? raw.map((item) => String(item)) : [];
    }
    case 'subform':
    case 'tableForm':
    case 'tableFormPro':
    case 'nestedTableForm':
    case 'nestedSubTableForm':
    case 'infiniteTableForm': {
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

function convertSystemValue(type: string, raw: unknown): unknown {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (type === 'number') {
    return toNullableNumber(raw);
  }
  if (type === 'datetime') {
    return formatDateTime(raw);
  }
  return String(raw);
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

  @Inject()
  private readonly dataPermissionService: DataPermissionService;

  /** 业务记录分页列表（排除软删），按创建时间倒序（同时间按 id 倒序） */
  async listRecords(
    rawFormId: unknown,
    query: { page?: unknown; pageSize?: unknown },
    viewer?: DataPermissionSubject | null,
  ): Promise<FormRecordPage> {
    return this.queryRecords(rawFormId, { page: query.page, pageSize: query.pageSize }, viewer);
  }

  /**
   * 业务记录分页查询（排除软删），支持结构化筛选（字段白名单校验 + 参数化 SQL，多条件 AND）与列排序：
   * 默认按创建时间倒序（同时间按 id 倒序）；pageSize 未传时使用 defaultPageSize（视图配置的分页大小）。
   * joins：可选 LEFT JOIN 描述（视图组合多个表单）：主表别名 m，被关联表按 j0/j1… 以 `target.id = m.<关联字段>`
   * 且 `target.is_deleted = 0` 关联；被关联字段以合成键 `relationField.targetField` 返回并可用于筛选（白名单 + 参数化）。
   * 排序（ADR-0026）：`sortField` / `sortOrder` 经白名单校验（主表标量业务字段、系统字段与已 JOIN 的 `alias.field`
   * 标量字段/系统字段；派生显示列与子表/上传/富文本等非标量列不可排），非法字段/方向 400。
   * 查看者（数据权限）：受限用户仅返回本人创建（`m.created_by = 本人`）的主表记录（COUNT 与 SELECT 同源参数化），
   * 被关联表不加创建人过滤（随可见主记录带出）；未传查看者表示系统内部调用，不做数据权限限制。
   */
  async queryRecords(
    rawFormId: unknown,
    query: {
      page?: unknown;
      pageSize?: unknown;
      defaultPageSize?: number;
      filters?: unknown;
      joins?: RecordQueryJoin[];
      sortField?: unknown;
      sortOrder?: unknown;
    } = {},
    viewer?: DataPermissionSubject | null,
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
    /** 排序白名单：逻辑字段名 → 安全 SQL 列表达式（仅标量列与系统字段，派生显示列/非标量列不入白名单） */
    const sortColumns: Record<string, string> = {};
    const addressableFields: FormField[] = [...meta.fields];
    for (const field of meta.fields) {
      filterColumns.set(field.name, `m.${quoteIdentifier(field.name)}`);
      if (isSortableFormFieldType(field.type)) {
        sortColumns[field.name] = `m.${quoteIdentifier(field.name)}`;
      }
    }
    // 主表系统字段与业务组件派生显示字段（列/筛选白名单，筛选走参数化表达式）
    const mainSystemFields = systemFormFields();
    mainSystemFields.forEach((field, index) => {
      addressableFields.push(field);
      filterColumns.set(field.name, `m.${quoteIdentifier(VIEW_SYSTEM_FIELDS[index].column)}`);
      sortColumns[field.name] = `m.${quoteIdentifier(VIEW_SYSTEM_FIELDS[index].column)}`;
    });
    for (const spec of derivedDisplayFieldSpecs(meta.fields)) {
      addressableFields.push(spec.field);
      filterColumns.set(spec.field.name, await this.derivedFilterExpression(spec, 'm'));
    }

    const joinInfos: Array<{
      join: RecordQueryJoin;
      tableAlias: string;
      fields: FormField[];
      fieldAliases: Map<string, string>;
    }> = [];
    for (const [joinIndex, join] of (query.joins ?? []).entries()) {
      const tableAlias = `j${joinIndex}`;
      joinClauses.push(
        `LEFT JOIN ${quoteIdentifier(join.targetMeta.tableName)} ${tableAlias} ` +
          `ON ${tableAlias}.${quoteIdentifier(join.rightField)} = m.${quoteIdentifier(join.leftField)} ` +
          `AND ${tableAlias}.is_deleted = 0`,
      );
      // 派生显示字段依赖来源业务字段列：自动补选来源字段
      const effectiveFields: FormField[] = [...join.fields];
      for (const spec of join.derived ?? []) {
        if (!effectiveFields.some((field) => field.name === spec.sourceField.name)) {
          effectiveFields.push(spec.sourceField);
        }
      }
      const fieldAliases = new Map<string, string>();
      effectiveFields.forEach((targetField, fieldIndex) => {
        const columnAlias = `__j${joinIndex}_${fieldIndex}`;
        joinSelects.push(`${tableAlias}.${quoteIdentifier(targetField.name)} AS ${quoteIdentifier(columnAlias)}`);
        const recordKey = `${join.prefix}.${targetField.name}`;
        if (!addressableFields.some((field) => field.name === recordKey)) {
          addressableFields.push({
            ...targetField,
            name: recordKey,
            label: `${join.label} / ${targetField.label}`,
          });
          filterColumns.set(recordKey, `${tableAlias}.${quoteIdentifier(targetField.name)}`);
        }
        fieldAliases.set(targetField.name, columnAlias);
        joinedBindings.push({ recordKey, alias: columnAlias, kind: 'field', field: targetField });
      });
      for (const targetField of join.fields) {
        if (!targetField.hidden && isSortableFormFieldType(targetField.type)) {
          sortColumns[`${join.prefix}.${targetField.name}`] = `${tableAlias}.${quoteIdentifier(targetField.name)}`;
        }
      }
      (join.system ?? []).forEach((def, systemIndex) => {
        const columnAlias = `__j${joinIndex}_s${systemIndex}`;
        joinSelects.push(`${tableAlias}.${quoteIdentifier(def.column)} AS ${quoteIdentifier(columnAlias)}`);
        const recordKey = `${join.prefix}.${def.key}`;
        sortColumns[recordKey] = `${tableAlias}.${quoteIdentifier(def.column)}`;
        if (!addressableFields.some((field) => field.name === recordKey)) {
          const synthetic: FormField = {
            name: recordKey,
            label: `${join.label} / ${def.label}`,
            type: def.type,
            required: false,
            defaultValue: null,
            placeholder: '',
            options: [],
            hidden: false,
          };
          addressableFields.push(synthetic);
          filterColumns.set(recordKey, `${tableAlias}.${quoteIdentifier(def.column)}`);
          joinedBindings.push({ recordKey, alias: columnAlias, kind: 'system', field: synthetic });
        }
      });
      for (const spec of join.derived ?? []) {
        const recordKey = `${join.prefix}.${spec.field.name}`;
        if (addressableFields.some((field) => field.name === recordKey)) {
          continue;
        }
        addressableFields.push({
          ...spec.field,
          name: recordKey,
          label: `${join.label} / ${spec.field.label}`,
        });
        filterColumns.set(recordKey, await this.derivedFilterExpression(spec, tableAlias));
      }
      joinInfos.push({ join, tableAlias, fields: effectiveFields, fieldAliases });
    }

    const filters = normalizeRecordFilters(query.filters, addressableFields, (field) => {
      const column = filterColumns.get(field.name);
      if (!column) {
        throw new ApiError(400, `不支持的筛选字段「${field.name}」`);
      }
      return column;
    });
    const filterSql = buildFilterClauses(filters);
    const restrictedUserId = await this.restrictedViewerId(viewer);
    const whereClauses = ['m.is_deleted = 0'];
    const whereParams: unknown[] = [];
    if (restrictedUserId !== null) {
      whereClauses.push('m.`created_by` = ?');
      whereParams.push(restrictedUserId);
    }
    if (filterSql.sql) {
      whereClauses.push(filterSql.sql);
      whereParams.push(...filterSql.params);
    }
    const where = whereClauses.join(' AND ');
    const fromSql = `${table} m${joinClauses.length > 0 ? ` ${joinClauses.join(' ')}` : ''}`;

    const countResult = this.expectRows(
      await this.query(`SELECT COUNT(*) AS total FROM ${fromSql} WHERE ${where}`, whereParams),
    );
    const total = Number(countResult[0]?.total ?? 0);
    const offset = (page - 1) * pageSize;
    const selectColumns = joinSelects.length > 0 ? `m.*, ${joinSelects.join(', ')}` : 'm.*';
    const sort = parseTableSort(
      { sortField: query.sortField, sortOrder: query.sortOrder },
      { fields: sortColumns, tiebreakers: [`m.${quoteIdentifier('id')}`] },
    );
    const orderBySql = sort.orderBySql ?? `m.${quoteIdentifier('created_at')} DESC, m.${quoteIdentifier('id')} DESC`;
    const result = await this.query(
      `SELECT ${selectColumns} FROM ${fromSql} WHERE ${where} ORDER BY ${orderBySql} LIMIT ${pageSize} OFFSET ${offset}`,
      whereParams,
    );
    const rows = this.expectRows(result);
    const list = await this.rowsToRecords(meta, rows);
    if (joinedBindings.length > 0) {
      // 组合列按被关联字段类型转换（与主表字段一致：选项保持原值、数字/日期格式化、多选反序列化等）
      rows.forEach((row, index) => {
        const record = list[index];
        for (const binding of joinedBindings) {
          const raw = row[binding.alias];
          record[binding.recordKey] =
            binding.kind === 'system'
              ? convertSystemValue(binding.field.type, raw)
              : convertRowValue(binding.field, raw);
        }
      });
    }
    // 被关联表的派生显示字段：按被关联表业务字段批量解析显示名称后写入 `<prefix>.<派生键>`
    for (const info of joinInfos) {
      const derived = info.join.derived ?? [];
      if (derived.length === 0) {
        continue;
      }
      const syntheticRecords: FormRecordItem[] = rows.map((row) => {
        const record = this.emptyRecord();
        for (const field of info.fields) {
          record[field.name] = convertRowValue(field, row[info.fieldAliases.get(field.name)!]);
        }
        return record;
      });
      await this.decorateBusinessDisplays(info.fields, syntheticRecords);
      for (const spec of derived) {
        const key = `${info.join.prefix}.${spec.field.name}`;
        rows.forEach((_row, index) => {
          list[index][key] = syntheticRecords[index][spec.field.name];
        });
      }
    }
    return { list, total, page, pageSize };
  }

  /**
   * 业务记录详情（不存在或已软删返回 404）。
   * 查看者受限且非本人创建时按 404「记录不存在」拒绝；例外：当前用户是该记录所属流程实例的流程参与人
   * （发起人、当前及历史任务处理人、抄送收件人）时允许只读查看。
   */
  async getRecord(
    rawFormId: unknown,
    rawRecordId: unknown,
    viewer?: DataPermissionSubject | null,
  ): Promise<FormRecordItem> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const recordId = parseRecordId(rawRecordId);
    const row = await this.findRecordRowOrThrow(meta, recordId);
    const restrictedUserId = await this.restrictedViewerId(viewer);
    if (restrictedUserId !== null && !this.isRecordCreator(row, restrictedUserId)) {
      const flowInstanceId = toNullableNumber(row.flow_instance_id);
      const participant = await this.isFlowParticipant(Number(meta.id), recordId, flowInstanceId, restrictedUserId);
      if (!participant) {
        throw new ApiError(404, '记录不存在');
      }
    }
    const [record] = await this.rowsToRecords(meta, [row]);
    return record;
  }

  /**
   * 已删除记录详情（回收站「查看」只读详情）：
   * 仅返回 is_deleted = 1 且 deleted_by 为指定账号的记录；未删除、他人删除或不存在一律 404（不泄漏他人删除的记录）。
   * 表单定义允许已软删（回收站数据页签按全部表单列出已删记录）；业务表缺失按 404 处理。
   */
  async getDeletedRecord(rawFormId: unknown, rawRecordId: unknown, userId: number): Promise<FormRecordItem> {
    const form = await this.formService.getFormIncludingDeleted(rawFormId);
    const meta = this.formService.toFormItem(form);
    if (!IDENTIFIER_PATTERN.test(meta.tableName)) {
      throw new ApiError(404, '记录不存在');
    }
    const recordId = parseRecordId(rawRecordId);
    let rows: Record<string, unknown>[];
    try {
      const result = await this.query(
        `SELECT * FROM ${quoteIdentifier(meta.tableName)} WHERE id = ? AND is_deleted = 1 AND deleted_by = ? LIMIT 1`,
        [recordId, userId],
      );
      rows = this.expectRows(result);
    } catch (error) {
      if (isMissingTableError(error)) {
        throw new ApiError(404, '记录不存在');
      }
      throw error;
    }
    if (rows.length === 0) {
      throw new ApiError(404, '记录不存在');
    }
    const [record] = await this.rowsToRecords(meta, rows);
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
    // 联动隐藏（执行器口径）：隐藏字段不随保存入参提交 —— 新建记录该列置空，合并值同步置空（后续字段联动条件与前端求值一致）
    for (let index = 0; index < meta.fields.length; index += 1) {
      const field = meta.fields[index];
      if (field.hidden || field.type === 'serial') {
        continue;
      }
      if (isFieldHiddenByControl(field, merged)) {
        fieldValues[index] = null;
        merged[field.name] = null;
      }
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

  /**
   * 整批导入记录（仅新增，不按主键更新）：
   * - 逐行按字段元数据全量校验（必填、类型、选项、校验规则、业务引用），并收集所有错误行号与原因；
   * - 任一行存在错误则整体不写入（imported=0，errors 列出全部错误行）；
   * - 全部通过后生成流水号，并以单条多行 INSERT 原子写入整批记录。
   */
  async importRecords(rawFormId: unknown, entries: RecordImportEntry[], userId: number): Promise<RecordImportResult> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const errors: RecordImportRowError[] = [];
    const validatedRows: FieldDefaultValue[][] = [];

    for (const entry of entries) {
      const payload = entry.values ?? {};
      const fieldValues: FieldDefaultValue[] = [];
      const merged: Record<string, unknown> = {};
      const rowMessages: string[] = [];
      const failedIndexes = new Set<number>();

      for (let index = 0; index < meta.fields.length; index += 1) {
        const field = meta.fields[index];
        if (field.hidden) {
          fieldValues.push(null);
          merged[field.name] = null;
          continue;
        }
        if (field.type === 'serial') {
          fieldValues.push(null);
          merged[field.name] = null;
          continue;
        }
        const raw = payload[field.name];
        try {
          const value = normalizeFieldValue(field, raw === undefined ? field.defaultValue : raw, {
            skipRequired: true,
          });
          fieldValues.push(value);
          merged[field.name] = value;
        } catch (error) {
          fieldValues.push(null);
          merged[field.name] = null;
          failedIndexes.add(index);
          rowMessages.push(error instanceof ApiError ? error.message : `字段「${field.label}」值不合法`);
        }
      }

      // 联动隐藏（执行器口径）：隐藏字段不随保存入参提交 —— 导入行该列置空，合并值同步置空（后续字段联动条件与前端求值一致）
      for (let index = 0; index < meta.fields.length; index += 1) {
        const field = meta.fields[index];
        if (field.hidden || field.type === 'serial' || failedIndexes.has(index)) {
          continue;
        }
        if (isFieldHiddenByControl(field, merged)) {
          fieldValues[index] = null;
          merged[field.name] = null;
        }
      }

      for (let index = 0; index < meta.fields.length; index += 1) {
        const field = meta.fields[index];
        if (field.hidden || field.type === 'serial' || !field.required || failedIndexes.has(index)) {
          continue;
        }
        if (!isFieldValueEmpty(field, fieldValues[index])) {
          continue;
        }
        if (isFieldHiddenByControl(field, merged)) {
          continue;
        }
        rowMessages.push(`字段「${field.label}」为必填项`);
      }

      for (let index = 0; index < meta.fields.length; index += 1) {
        const field = meta.fields[index];
        if (field.hidden || field.type === 'serial' || failedIndexes.has(index)) {
          continue;
        }
        const value = fieldValues[index];
        if (value === null || value === undefined) {
          continue;
        }
        try {
          await this.assertBusinessReferences([field], [value], null);
        } catch (error) {
          rowMessages.push(error instanceof ApiError ? error.message : `字段「${field.label}」引用校验失败`);
        }
      }

      if (rowMessages.length > 0) {
        errors.push({ row: entry.row, message: [...new Set(rowMessages)].join('；') });
      } else {
        validatedRows.push(fieldValues);
      }
    }

    if (errors.length > 0) {
      return { total: entries.length, imported: 0, errors };
    }
    if (validatedRows.length === 0) {
      return { total: 0, imported: 0, errors: [] };
    }

    const serialIndexes: number[] = [];
    for (let index = 0; index < meta.fields.length; index += 1) {
      const field = meta.fields[index];
      if (!field.hidden && field.type === 'serial') {
        serialIndexes.push(index);
      }
    }
    for (const fieldValues of validatedRows) {
      for (const index of serialIndexes) {
        const field = meta.fields[index];
        fieldValues[index] = await this.serialService.generateSerial(
          Number(meta.id),
          field.name,
          field.serialPrefix ?? '',
        );
      }
    }

    const columns = [
      ...meta.fields.map((field) => quoteIdentifier(field.name)),
      '`created_by`',
      '`created_at`',
      '`updated_by`',
      '`updated_at`',
      '`is_deleted`',
      '`flow_status`',
      '`flow_instance_id`',
    ];
    const rowPlaceholders = `(${[...meta.fields.map(() => '?'), '?', 'NOW()', '?', 'NOW()', '0', "'none'", 'NULL'].join(
      ', ',
    )})`;
    const params: unknown[] = [];
    for (const fieldValues of validatedRows) {
      params.push(...meta.fields.map((field, index) => toDbParam(field, fieldValues[index])), userId, userId);
    }
    const sql =
      `INSERT INTO ${quoteIdentifier(meta.tableName)} (${columns.join(', ')}) ` +
      `VALUES ${validatedRows.map(() => rowPlaceholders).join(', ')}`;
    await this.query(sql, params);
    return { total: entries.length, imported: validatedRows.length, errors: [] };
  }

  /**
   * 更新业务记录（部分字段更新）：校验必填与类型，维护 updated_by/at；草稿保存（options.draft）跳过必填校验。
   * 查看者受限且非本人创建时按 404「记录不存在」拒绝（只读例外仅限查看，不适用编辑）；
   * 先查记录并完成存在性/受限非本人 404 判定，再解析 payload（畸形 body 访问非本人记录仍为 404，不泄露存在性）。
   */
  async updateRecord(
    rawFormId: unknown,
    rawRecordId: unknown,
    input: unknown,
    userId: number,
    options: { draft?: boolean } = {},
    viewer?: DataPermissionSubject | null,
  ): Promise<FormRecordItem> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const recordId = parseRecordId(rawRecordId);
    const existingRow = await this.findRecordRowOrThrow(meta, recordId);
    const restrictedUserId = await this.restrictedViewerId(viewer);
    if (restrictedUserId !== null && !this.isRecordCreator(existingRow, restrictedUserId)) {
      throw new ApiError(404, '记录不存在');
    }
    const payload = requireRecordPayload(input);
    // 审批期间允许编辑（#87 F3：编辑入口纯保存，不再锁定字段；是否可编辑由入口按钮权限控制，删除仍受审批中限制）

    const sets: string[] = [];
    const params: unknown[] = [];
    const nextValues: FieldDefaultValue[] = meta.fields.map(() => null);
    // 合并后的字段值（提交值 + 库中现值）：用于联动条件求值（联动隐藏的必填字段跳过必填校验、隐藏字段忽略保存入参）
    const merged: Record<string, unknown> = {};
    const pendingUpdates: Array<{ index: number; field: FormField; value: FieldDefaultValue }> = [];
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
      pendingUpdates.push({ index, field, value });
    }
    for (const update of pendingUpdates) {
      const { field, index, value } = update;
      // 联动隐藏（执行器口径）：隐藏字段不随保存入参提交 —— 忽略提交值、保留历史值
      if (field.type !== 'serial' && isFieldHiddenByControl(field, merged)) {
        merged[field.name] = convertRowValue(field, existingRow[field.name]);
        continue;
      }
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
        // 联动隐藏的字段跳过必填校验：运行时隐藏字段不参与提交，与前端语义一致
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

  /**
   * 软删业务记录：置 is_deleted = 1 并记录删除人/删除时间（deleted_by/deleted_at）与 updated_by/at。
   * 查看者受限且非本人创建时按 404「记录不存在」拒绝（先于审批中校验，不泄露记录存在性）。
   */
  async deleteRecord(
    rawFormId: unknown,
    rawRecordId: unknown,
    userId: number,
    viewer?: DataPermissionSubject | null,
  ): Promise<void> {
    const form = await this.formService.getActiveForm(rawFormId);
    const meta = this.formService.toFormItem(form);
    const recordId = parseRecordId(rawRecordId);
    const row = await this.findRecordRowOrThrow(meta, recordId);
    const restrictedUserId = await this.restrictedViewerId(viewer);
    if (restrictedUserId !== null && !this.isRecordCreator(row, restrictedUserId)) {
      throw new ApiError(404, '记录不存在');
    }
    if (String(row.flow_status ?? 'none') === 'pending') {
      throw new ApiError(400, '记录正在审批中，不可删除');
    }
    await this.query(
      `UPDATE ${quoteIdentifier(meta.tableName)} SET is_deleted = 1, deleted_by = ?, deleted_at = NOW(), updated_by = ?, updated_at = NOW() WHERE id = ? AND is_deleted = 0`,
      [userId, userId, recordId],
    );
  }

  /**
   * 查看者的数据权限判定：受限时返回其用户 id（仅可见本人直接新建的业务记录）；
   * 未传查看者（系统内部调用）或不受限（含 admin 豁免）返回 null，表示不做数据权限限制。
   */
  private async restrictedViewerId(viewer?: DataPermissionSubject | null): Promise<number | null> {
    if (!viewer) {
      return null;
    }
    const restricted = await this.dataPermissionService.isRestricted(viewer);
    return restricted ? Number(viewer.id) : null;
  }

  /** 记录创建人是否为指定用户（历史数据 created_by 为空视为非本人创建） */
  private isRecordCreator(row: Record<string, unknown>, userId: number): boolean {
    return toNullableNumber(row.created_by) === userId;
  }

  /**
   * 流程参与人判定（与 getInstanceDetail / getRecordFlowDetail 口径一致，供受限用户的只读例外使用）：
   * 取记录关联的流程实例（record.flow_instance_id 不为空时用之，否则回退该表单 + 记录的最新实例），
   * 当前用户为发起人，或该实例存在任意审批任务处理人（含当前与历史任务，已转交/已取消/已处理均算），
   * 或存在任意抄送收件人，即视为流程参与人；无流程实例返回 false。
   */
  private async isFlowParticipant(
    formId: number,
    recordId: number,
    flowInstanceId: number | null,
    userId: number,
  ): Promise<boolean> {
    let instance: Record<string, unknown> | undefined;
    if (flowInstanceId !== null) {
      const rows = rawQueryRows(
        await this.query('SELECT `id`, `initiator_id` FROM `flow_instance` WHERE `id` = ? LIMIT 1', [flowInstanceId]),
      );
      instance = rows[0];
    }
    if (!instance) {
      const rows = rawQueryRows(
        await this.query(
          'SELECT `id`, `initiator_id` FROM `flow_instance` WHERE `form_id` = ? AND `record_id` = ? ' +
            'ORDER BY `id` DESC LIMIT 1',
          [formId, recordId],
        ),
      );
      instance = rows[0];
    }
    if (!instance) {
      return false;
    }
    const instanceId = Number(instance.id);
    if (Number(instance.initiator_id) === userId) {
      return true;
    }
    const taskRows = rawQueryRows(
      await this.query('SELECT `id` FROM `flow_task` WHERE `instance_id` = ? AND `assignee_id` = ? LIMIT 1', [
        instanceId,
        userId,
      ]),
    );
    if (taskRows.length > 0) {
      return true;
    }
    const ccRows = rawQueryRows(
      await this.query('SELECT `id` FROM `flow_cc_record` WHERE `instance_id` = ? AND `recipient_id` = ? LIMIT 1', [
        instanceId,
        userId,
      ]),
    );
    return ccRows.length > 0;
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

  private emptyRecord(): FormRecordItem {
    return {
      id: 0,
      createdBy: null,
      createdAt: null,
      updatedBy: null,
      updatedAt: null,
      flowStatus: 'none',
      flowInstanceId: null,
    };
  }

  /**
   * 行 → 记录响应：业务表字段值 + 系统字段，并解析业务组件显示名称：
   * - 用户选择/单选用户弹窗 `<列名>Name`：用户姓名（用户已删除则为 null）；
   * - 部门选择/单选部门弹窗 `<列名>Name`：部门名称（部门已删除则为 null）；
   * - 多选弹窗选择器 `<列名>Names`：名称数组（与 ID 顺序一致，已删除的目标跳过）；
   * - 关联表单 `<列名>Title`：目标记录标题（目标记录/目标表单不存在则为 null）。
   */
  private async rowsToRecords(meta: FormItem, rows: Record<string, unknown>[]): Promise<FormRecordItem[]> {
    const records = rows.map((row) => this.rowToRecord(meta, row));
    await this.decorateBusinessDisplays(meta.fields, records);
    return records;
  }

  /** 为记录补充业务组件派生显示字段（主表与被关联表共用） */
  private async decorateBusinessDisplays(fields: FormField[], records: FormRecordItem[]): Promise<void> {
    const userFields = fields.filter(
      (field) => field.type === 'userSelect' || (field.type === 'userPicker' && !field.multiple),
    );
    const deptFields = fields.filter(
      (field) => field.type === 'deptSelect' || (field.type === 'deptPicker' && !field.multiple),
    );
    const multiUserFields = fields.filter((field) => field.type === 'userPicker' && field.multiple === true);
    const multiDeptFields = fields.filter((field) => field.type === 'deptPicker' && field.multiple === true);
    const roleFields = fields.filter((field) => field.type === 'rolePicker' && !pickerMultipleOf(field));
    const multiRoleFields = fields.filter((field) => field.type === 'rolePicker' && pickerMultipleOf(field));
    const relationFields = fields.filter((field) => field.type === 'relation');
    const hasAny =
      userFields.length > 0 ||
      deptFields.length > 0 ||
      multiUserFields.length > 0 ||
      multiDeptFields.length > 0 ||
      roleFields.length > 0 ||
      multiRoleFields.length > 0 ||
      relationFields.length > 0;
    if (records.length === 0 || !hasAny) {
      return;
    }

    const userIds = this.collectIds(records, [...userFields, ...multiUserFields]);
    const deptIds = this.collectIds(records, [...deptFields, ...multiDeptFields]);
    const roleIds = this.collectIds(records, [...roleFields, ...multiRoleFields]);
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
    for (const field of roleFields) {
      for (const record of records) {
        const id = record[field.name];
        record[businessDisplayKey(field)] = typeof id === 'number' ? (roleNames.get(id) ?? null) : null;
      }
    }
    const assignNames = (nameFields: FormField[], names: Map<number, string>): void => {
      for (const field of nameFields) {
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
    assignNames(multiRoleFields, roleNames);
    for (const field of relationFields) {
      const titles = await this.resolveRelationTitles(field, records);
      for (const record of records) {
        const id = record[field.name];
        record[businessDisplayKey(field)] = typeof id === 'number' ? (titles.get(id) ?? null) : null;
      }
    }
  }

  /**
   * 派生显示字段的筛选 SQL 表达式（参数化占位符由 buildFilterClauses 追加，表达式本身只含已校验元数据标识符）：
   * - `<列名>Name`（用户/部门）：相关子查询取 sys_user / sys_dept 名称；
   * - `<列名>Names`（多选弹窗选择器）：相关子查询按 ID 顺序聚合名称（GROUP_CONCAT）；
   * - `<列名>Title`（关联表单）：相关子查询按标题推导规则（文本优先，随后数值/日期/流水号，回退 记录 #id）。
   */
  private async derivedFilterExpression(spec: DerivedFieldSpec, tableAlias: string): Promise<string> {
    const source = spec.sourceField;
    const column = `${tableAlias}.${quoteIdentifier(source.name)}`;
    if (source.type === 'userSelect' || (source.type === 'userPicker' && source.multiple !== true)) {
      return `(SELECT \`u\`.\`name\` FROM \`sys_user\` \`u\` WHERE \`u\`.\`id\` = ${column})`;
    }
    if (source.type === 'deptSelect' || (source.type === 'deptPicker' && source.multiple !== true)) {
      return `(SELECT \`d\`.\`name\` FROM \`sys_dept\` \`d\` WHERE \`d\`.\`id\` = ${column})`;
    }
    if (source.type === 'rolePicker' && !pickerMultipleOf(source)) {
      return `(SELECT \`r\`.\`name\` FROM \`sys_role\` \`r\` WHERE \`r\`.\`id\` = ${column})`;
    }
    if (source.type === 'userPicker' || source.type === 'deptPicker' || source.type === 'rolePicker') {
      const table = source.type === 'rolePicker' ? 'sys_role' : source.type === 'userPicker' ? 'sys_user' : 'sys_dept';
      return (
        `(SELECT GROUP_CONCAT(\`t\`.\`name\` ORDER BY \`t\`.\`id\` SEPARATOR '、') ` +
        `FROM \`${table}\` \`t\` WHERE JSON_CONTAINS(${column}, JSON_ARRAY(\`t\`.\`id\`)))`
      );
    }
    if (source.type === 'relation') {
      return this.relationTitleFilterExpression(source, column);
    }
    return column;
  }

  /** 关联表单派生标题（`<列名>Title`）的筛选 SQL 表达式（按标题推导规则近似：文本 → 数值/日期/流水号 → 记录 #id） */
  private async relationTitleFilterExpression(source: FormField, column: string): Promise<string> {
    if (!source.targetFormId) {
      return 'NULL';
    }
    const targetDef = await this.FormDef.findOne({ id: source.targetFormId });
    if (!targetDef || targetDef.isDeleted) {
      return 'NULL';
    }
    const targetMeta = this.formService.toFormItem(targetDef);
    const t = 'tt';
    const parts: string[] = [];
    for (const field of targetMeta.fields) {
      if (field.type === 'input' || field.type === 'textarea') {
        parts.push(`NULLIF(TRIM(${t}.${quoteIdentifier(field.name)}), '')`);
      }
    }
    for (const field of targetMeta.fields) {
      const col = `${t}.${quoteIdentifier(field.name)}`;
      if (field.type === 'number' || field.type === 'rate' || field.type === 'slider') {
        parts.push(`CAST(CAST(${col} AS DOUBLE) AS CHAR)`);
      } else if (field.type === 'date') {
        parts.push(`DATE_FORMAT(${col}, '%Y-%m-%d')`);
      } else if (field.type === 'datetime') {
        parts.push(`DATE_FORMAT(${col}, '%Y-%m-%d %H:%i:%s')`);
      } else if (field.type === 'serial') {
        parts.push(`NULLIF(TRIM(${col}), '')`);
      }
    }
    const fallback = `CONCAT('记录 #', ${t}.\`id\`)`;
    const titleExpr = parts.length > 0 ? `COALESCE(${parts.join(', ')}, ${fallback})` : fallback;
    return (
      `(SELECT ${titleExpr} FROM ${quoteIdentifier(targetMeta.tableName)} ${t} ` +
      `WHERE ${t}.\`id\` = ${column} AND ${t}.\`is_deleted\` = 0)`
    );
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
            if (!user || user.isDeleted) {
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
            if (!dept || dept.isDeleted) {
              throw new ApiError(400, `字段「${field.label}」选择的部门不存在`);
            }
          }
          break;
        }
        case 'rolePicker': {
          for (const roleId of ids) {
            const rows = this.expectRows(
              await this.query('SELECT id FROM `sys_role` WHERE id = ? AND is_deleted = 0 LIMIT 1', [roleId]),
            );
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
