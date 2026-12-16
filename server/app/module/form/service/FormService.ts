import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import {
  DEFAULT_TABLE_PREFIX,
  buildCreateTableSql,
  defaultLayout,
  normalizeFields,
  normalizeLayout,
  parseFormId,
  parseFormName,
  parseTableName,
  requireObject,
  type FormField,
  type FormLayoutNode,
} from '../lib/schema.ts';
import { formatDateTime } from '../lib/time.ts';
import { FormDef } from '../model/FormDef.ts';

export interface FormItem {
  id: number;
  name: string;
  tableName: string;
  fields: FormField[];
  layout: FormLayoutNode[];
  createdAt: string | null;
  updatedAt: string | null;
}

interface RawQueryResult {
  rows?: Record<string, unknown>[];
}

function isDuplicateKeyError(error: unknown): boolean {
  const err = error as { code?: string; errno?: number } | null;
  return err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
}

/**
 * 表单定义服务：表单定义 CRUD、字段/布局元数据校验与受控 DDL（新表单 CREATE TABLE）。
 * 删除表单仅软删元数据，永不 DROP 业务表（ADR-0002）；字段新增/修改类型属于 #9 字段演进。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class FormService {
  @Inject()
  private readonly FormDef: typeof FormDef;

  /** 表单定义列表（排除已软删），可按名称/表名模糊搜索，按 id 升序 */
  async listForms(keywordRaw?: unknown): Promise<FormItem[]> {
    const keyword = typeof keywordRaw === 'string' ? keywordRaw.trim().toLowerCase() : '';
    const forms = await this.FormDef.find().order('id', 'asc');
    return forms
      .filter((form) => !form.isDeleted)
      .filter(
        (form) =>
          !keyword ||
          form.name.toLowerCase().includes(keyword) ||
          String(form.tableName).toLowerCase().includes(keyword),
      )
      .map((form) => this.toFormItem(form));
  }

  /** 表单定义详情（已软删视为不存在） */
  async getForm(rawId: unknown): Promise<FormItem> {
    const form = await this.getActiveForm(rawId);
    return this.toFormItem(form);
  }

  /** 保存表单：校验并规范化字段元数据与布局 → 落库元数据 → 创建业务表（默认 lc_form_<id> 或手填表名） */
  async createForm(input: unknown): Promise<FormItem> {
    const payload = requireObject(input);
    const name = parseFormName(payload.name);

    let customTableName: string | null = null;
    if (payload.tableName !== undefined && payload.tableName !== null && payload.tableName !== '') {
      customTableName = parseTableName(payload.tableName);
      await this.ensureTableNameAvailable(customTableName);
    }

    const fields = normalizeFields(payload.fields);
    const layout =
      payload.layout === undefined || payload.layout === null
        ? defaultLayout(fields)
        : normalizeLayout(payload.layout, fields);

    // 默认表名依赖自增 id：先以临时唯一表名占位落库，拿到 id 后换成最终表名
    const placeholderTableName = `lc_new_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    let created: FormDef;
    try {
      created = await this.FormDef.create({
        name,
        tableName: placeholderTableName,
        fields,
        layout,
        isDeleted: false,
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ApiError(400, `表名「${customTableName ?? ''}」已存在`);
      }
      throw error;
    }
    const id = Number(created.id);
    const tableName = customTableName ?? `${DEFAULT_TABLE_PREFIX}${id}`;

    try {
      if (!customTableName) {
        await this.ensureTableNameAvailable(tableName);
      }
      await this.FormDef.update({ id }, { tableName });
      await this.FormDef.query(buildCreateTableSql(tableName, fields));
    } catch (error) {
      // 建表失败：回滚刚创建的表单定义元数据（不留下无物理表的半成品表单）
      await this.FormDef.remove({ id }, true).catch(() => undefined);
      if (error instanceof ApiError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new ApiError(400, `建表失败：${message}`);
    }

    return this.getForm(id);
  }

  /**
   * 编辑表单：可修改名称、布局与字段属性（标签/必填/默认值/占位提示/选项）；
   * 表名不可修改；新增/删除字段或修改字段类型属于 #9 字段演进，本票拒绝。
   */
  async updateForm(rawId: unknown, input: unknown): Promise<FormItem> {
    const form = await this.getActiveForm(rawId);
    const payload = requireObject(input);
    const changes: { name?: string; fields?: FormField[]; layout?: FormLayoutNode[] } = {};

    if ('name' in payload) {
      changes.name = parseFormName(payload.name);
    }
    if ('tableName' in payload && payload.tableName !== undefined && payload.tableName !== null) {
      if (String(payload.tableName).trim() !== form.tableName) {
        throw new ApiError(400, '表名不可修改');
      }
    }

    const existingFields = this.readFields(form);
    let fields = existingFields;
    if ('fields' in payload) {
      const normalized = normalizeFields(payload.fields);
      this.assertFieldsUnchanged(existingFields, normalized);
      fields = normalized;
      changes.fields = normalized;
    }

    if ('layout' in payload) {
      changes.layout =
        payload.layout === undefined || payload.layout === null
          ? defaultLayout(fields)
          : normalizeLayout(payload.layout, fields);
    }

    if (Object.keys(changes).length > 0) {
      await this.FormDef.update({ id: form.id }, changes);
    }
    return this.getForm(Number(form.id));
  }

  /** 删除表单：仅软删元数据，绝不 DROP 业务表（ADR-0002） */
  async deleteForm(rawId: unknown): Promise<void> {
    const form = await this.getActiveForm(rawId);
    await this.FormDef.update({ id: form.id }, { isDeleted: true });
  }

  /** 取未软删的表单定义模型（记录 API / 菜单目标校验复用） */
  async getActiveForm(rawId: unknown): Promise<FormDef> {
    const id = parseFormId(rawId);
    const form = await this.FormDef.findOne({ id });
    if (!form || form.isDeleted) {
      throw new ApiError(404, '表单不存在');
    }
    return form;
  }

  toFormItem(form: FormDef): FormItem {
    return {
      id: Number(form.id),
      name: form.name,
      tableName: form.tableName,
      fields: this.readFields(form),
      layout: this.readLayout(form),
      createdAt: formatDateTime(form.createdAt),
      updatedAt: formatDateTime(form.updatedAt),
    };
  }

  private readFields(form: FormDef): FormField[] {
    const raw = form.fields as unknown;
    if (Array.isArray(raw)) {
      return raw as FormField[];
    }
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? (parsed as FormField[]) : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  private readLayout(form: FormDef): FormLayoutNode[] {
    const raw = form.layout as unknown;
    if (Array.isArray(raw)) {
      return raw as FormLayoutNode[];
    }
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed) ? (parsed as FormLayoutNode[]) : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  /** 同一表单内字段集合与类型必须保持不变（字段演进在 #9 接入） */
  private assertFieldsUnchanged(existing: FormField[], next: FormField[]): void {
    if (existing.length !== next.length) {
      throw new ApiError(
        400,
        '字段新增、删除或修改类型将在后续版本支持，当前仅可修改字段的标签、必填、默认值、占位提示与选项',
      );
    }
    const existingTypes = new Map(existing.map((field) => [field.name, field.type]));
    for (const field of next) {
      if (existingTypes.get(field.name) !== field.type) {
        throw new ApiError(
          400,
          '字段新增、删除或修改类型将在后续版本支持，当前仅可修改字段的标签、必填、默认值、占位提示与选项',
        );
      }
    }
  }

  /** 表名唯一性：不得与任何表单定义（含已软删）或数据库中已有物理表重名 */
  private async ensureTableNameAvailable(tableName: string): Promise<void> {
    const existing = await this.FormDef.findOne({ tableName });
    if (existing) {
      throw new ApiError(400, `表名「${tableName}」已存在`);
    }
    const rawQuery = this.FormDef.query.bind(this.FormDef) as (
      sql: string,
      values?: unknown[],
      options?: { model?: unknown },
    ) => Promise<unknown>;
    const result = (await rawQuery(
      `SELECT TABLE_NAME AS table_name
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [tableName],
      { model: null },
    )) as RawQueryResult;
    const rows = result?.rows ?? [];
    if (rows.length > 0) {
      throw new ApiError(400, `表名「${tableName}」已存在`);
    }
  }
}
