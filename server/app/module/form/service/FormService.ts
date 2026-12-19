import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isDuplicateKeyError } from '../../../lib/db_errors.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { rawQuery } from '../../../lib/raw_query.ts';
import { requireObject } from '../../../lib/validation.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import {
  DEFAULT_TABLE_PREFIX,
  buildCreateTableSql,
  columnTypeForField,
  defaultLayout,
  normalizeFields,
  normalizeLayout,
  parseFormId,
  parseFormName,
  parseTableName,
  quoteIdentifier,
  type FormField,
  type FormLayoutNode,
} from '../lib/schema.ts';
import { formatDateTime } from '../lib/time.ts';
import { FormDef } from '../model/FormDef.ts';
import { SerialService } from './SerialService.ts';

export interface FormItem {
  id: number;
  name: string;
  tableName: string;
  fields: FormField[];
  layout: FormLayoutNode[];
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * 表单定义服务：表单定义 CRUD、字段/布局元数据校验与受控 DDL（新表单 CREATE TABLE）。
 * 删除表单仅软删元数据，永不 DROP 业务表（ADR-0002）；字段新增/修改类型属于 #9 字段演进。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class FormService {
  @Inject()
  private readonly FormDef: typeof FormDef;

  @Inject()
  private readonly serialService: SerialService;

  /**
   * 表单设计列表（统一分页形状，排除已软删，按 id 升序）：
   * `keyword` 按名称/业务表名模糊搜索（忽略大小写与首尾空白）；未传分页参数按默认分页返回。
   */
  async listForms(query: ListQuery): Promise<ListPage<FormItem>> {
    const keyword = query.keyword.toLowerCase();
    const forms = (await this.listAllForms()).filter(
      (form) => !keyword || form.name.toLowerCase().includes(keyword) || form.tableName.toLowerCase().includes(keyword),
    );
    return paginate(forms, query);
  }

  /** 全部未软删表单（按 id 升序；供跨模块候选项与表单设计器关联目标使用） */
  async listAllForms(): Promise<FormItem[]> {
    const forms = await this.FormDef.find().order('id', 'asc');
    return forms.filter((form) => !form.isDeleted).map((form) => this.toFormItem(form));
  }

  /** 表单候选项：未删除表单的 id 与名称（按 id 升序） */
  async listFormOptions(): Promise<Array<{ id: number; name: string }>> {
    const forms = await this.listAllForms();
    return forms.map((form) => ({ id: form.id, name: form.name }));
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
    await this.assertRelationTargets(fields);
    await this.ensureSerialCounter(fields);
    const layout =
      payload.layout === undefined || payload.layout === null
        ? defaultLayout(fields)
        : normalizeLayout(payload.layout, fields, await this.loadButtonIds());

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
   * 编辑表单（受控演进，ADR-0002）：可修改名称、布局与字段属性，新增字段（ADD COLUMN）、
   * 修改字段类型（MODIFY COLUMN）、隐藏/停用字段；不允许删除字段列（只能隐藏/停用），表名不可修改。
   * 先执行物理表变更，成功后才落库字段元数据；失败则字段定义与物理列保持原状。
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
    let fieldsChanged = false;
    if ('fields' in payload) {
      const normalized = normalizeFields(payload.fields);
      this.assertNoFieldRemoved(existingFields, normalized);
      await this.assertRelationTargets(normalized);
      await this.ensureSerialCounter(normalized);
      fields = normalized;
      fieldsChanged = true;
      changes.fields = normalized;
    }

    if ('layout' in payload) {
      changes.layout =
        payload.layout === undefined || payload.layout === null
          ? defaultLayout(fields)
          : normalizeLayout(payload.layout, fields, await this.loadButtonIds());
    } else if (fieldsChanged) {
      // 未显式提供布局时，既有布局必须仍完整引用全部字段（新增字段须同步调整布局）
      normalizeLayout(this.readLayout(form), fields, await this.loadButtonIds());
    }

    // 受控 DDL：先改物理表，成功后才更新元数据（失败时元数据保持原状）
    if (fieldsChanged) {
      await this.applyFieldEvolutionDdl(form.tableName, existingFields, fields);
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

  /**
   * 批量删除表单（整批原子软删）：先校验全部 id 存在且未软删，
   * 任一不可删则整批失败并返回具体原因（404「表单不存在（ID：x）」），校验通过后再逐个软删元数据；
   * 绝不 DROP 业务表（ADR-0002）。
   */
  async batchDeleteForms(input: unknown): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const forms: FormDef[] = [];
    for (const id of ids) {
      const form = await this.FormDef.findOne({ id });
      if (!form || form.isDeleted) {
        throw new ApiError(404, `表单不存在（ID：${id}）`);
      }
      forms.push(form);
    }
    for (const form of forms) {
      await this.FormDef.update({ id: form.id }, { isDeleted: true });
    }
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
    return this.normalizeStoredFields(readJsonArray<FormField>(form.fields as unknown));
  }

  /** 兼容 #9 之前保存的字段元数据：缺失 hidden 时视为未隐藏 */
  private normalizeStoredFields(fields: unknown[]): FormField[] {
    return (fields as FormField[]).map((field) => ({ ...field, hidden: field.hidden === true }));
  }

  private readLayout(form: FormDef): FormLayoutNode[] {
    return readJsonArray<FormLayoutNode>(form.layout as unknown);
  }

  /** 全局按钮目录中现有按钮定义 id 集合（布局按钮节点引用校验用） */
  private async loadButtonIds(): Promise<Set<number>> {
    const buttons = await SysButton.find();
    return new Set(buttons.map((button) => Number(button.id)));
  }

  /** 不允许删除字段列：既有字段必须全部保留（只能隐藏/停用） */
  private assertNoFieldRemoved(existing: FormField[], next: FormField[]): void {
    const nextNames = new Set(next.map((field) => field.name));
    for (const field of existing) {
      if (!nextNames.has(field.name)) {
        throw new ApiError(400, `字段「${field.label}」不可删除，只能隐藏/停用`);
      }
    }
  }

  /** 关联表单字段必须指向存在且未软删的目标表单 */
  private async assertRelationTargets(fields: FormField[]): Promise<void> {
    for (const field of fields) {
      if (field.type !== 'relation') {
        continue;
      }
      const targetId = field.targetFormId;
      const target = targetId ? await this.FormDef.findOne({ id: targetId }) : null;
      if (!target || target.isDeleted) {
        throw new ApiError(400, `关联表单字段「${field.label}」的目标表单不存在`);
      }
    }
  }

  /** 保存含流水号字段的表单时确保序号计数器元数据表 serial_counter 已创建 */
  private async ensureSerialCounter(fields: FormField[]): Promise<void> {
    if (fields.some((field) => field.type === 'serial')) {
      await this.serialService.ensureCounterTable();
    }
  }

  /**
   * 受控 DDL 演进（ADR-0002）：修改字段类型 MODIFY COLUMN、新增字段 ADD COLUMN（均为可空列）。
   * 所有变更合并为单条 ALTER TABLE（MySQL 8+ 原子 DDL：任一步失败则整条回滚，物理列保持原状）；
   * 不提供 DROP COLUMN 能力。
   */
  private async applyFieldEvolutionDdl(tableName: string, existing: FormField[], next: FormField[]): Promise<void> {
    const existingByName = new Map(existing.map((field) => [field.name, field]));
    const modified: FormField[] = [];
    const added: FormField[] = [];
    for (const field of next) {
      const previous = existingByName.get(field.name);
      if (!previous) {
        added.push(field);
        continue;
      }
      if (columnTypeForField(previous) !== columnTypeForField(field)) {
        modified.push(field);
      }
    }
    if (modified.length === 0 && added.length === 0) {
      return;
    }
    const clauses = [
      ...modified.map((field) => `MODIFY COLUMN ${quoteIdentifier(field.name)} ${columnTypeForField(field)} NULL`),
      ...added.map((field) => `ADD COLUMN ${quoteIdentifier(field.name)} ${columnTypeForField(field)} NULL`),
    ];
    try {
      await this.FormDef.query(`ALTER TABLE ${quoteIdentifier(tableName)} ${clauses.join(', ')}`);
    } catch (error) {
      // 原子 DDL 失败：物理列未变，且元数据尚未落库，字段类型与表单定义保持原状
      throw new ApiError(400, this.buildFieldEvolutionErrorMessage(error, modified, added));
    }
  }

  /** 将 MySQL DDL 失败详情转为明确的字段级中文错误（尽量指明字段标签） */
  private buildFieldEvolutionErrorMessage(error: unknown, modified: FormField[], added: FormField[]): string {
    const detail = error instanceof Error ? error.message : String(error);
    const matchedName = /column '([^']+)'/i.exec(detail)?.[1] ?? '';
    const candidates = [...modified, ...added];
    const matched = matchedName ? candidates.find((field) => field.name === matchedName) : undefined;
    const target = matched ?? (modified.length === 1 ? modified[0] : undefined);
    if (target) {
      const action = modified.includes(target) ? '类型转换失败' : '新增失败';
      return `字段「${target.label}」${action}：${detail}`;
    }
    if (added.length === 1 && modified.length === 0) {
      return `字段「${added[0].label}」新增失败：${detail}`;
    }
    return `字段演进失败：${detail}`;
  }

  /** 表名唯一性：不得与任何表单定义（含已软删）或数据库中已有物理表重名 */
  private async ensureTableNameAvailable(tableName: string): Promise<void> {
    const existing = await this.FormDef.findOne({ tableName });
    if (existing) {
      throw new ApiError(400, `表名「${tableName}」已存在`);
    }
    const result = await rawQuery(
      this.FormDef,
      `SELECT TABLE_NAME AS table_name
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [tableName],
    );
    const rows = result.rows ?? [];
    if (rows.length > 0) {
      throw new ApiError(400, `表名「${tableName}」已存在`);
    }
  }
}
