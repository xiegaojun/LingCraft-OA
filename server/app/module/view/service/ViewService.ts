import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import type { FormField } from '../../form/lib/schema.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { FormRecordService, type FormRecordPage } from '../../form/service/FormRecordService.ts';
import { FormService } from '../../form/service/FormService.ts';
import {
  DEFAULT_VIEW_PAGE_SIZE,
  defaultViewColumns,
  normalizeViewColumns,
  normalizeViewSearchItems,
  parseViewFormId,
  parseViewName,
  parseViewPageSize,
  requireViewObject,
  type ViewColumn,
  type ViewSearchItem,
} from '../lib/view-schema.ts';
import { ViewDef } from '../model/ViewDef.ts';

export interface ViewItem {
  id: number;
  name: string;
  formId: number;
  formName: string | null;
  columns: ViewColumn[];
  searchItems: ViewSearchItem[];
  pageSize: number;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 视图设计器候选项：未删除表单及其字段元数据（配置列/搜索项用） */
export interface ViewFormOption {
  id: number;
  name: string;
  fields: FormField[];
}

/** 视图下拉候选项（菜单管理选择目标视图用） */
export interface ViewOption {
  id: number;
  name: string;
}

function parseViewId(rawId: unknown): number {
  const id = typeof rawId === 'number' ? rawId : Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(404, '视图不存在');
  }
  return id;
}

function readJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) {
    return raw as T[];
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * 视图定义服务：视图 CRUD（数据源为单个表单）。
 * 列与搜索项按数据源表单的字段元数据做白名单校验；删除为软删。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ViewService {
  @Inject()
  private readonly ViewDef: typeof ViewDef;

  @Inject()
  private readonly FormDef: typeof FormDef;

  @Inject()
  private readonly formService: FormService;

  @Inject()
  private readonly formRecordService: FormRecordService;

  /** 视图定义列表（排除已软删），可按名称模糊搜索，按 id 升序 */
  async listViews(keywordRaw?: unknown): Promise<ViewItem[]> {
    const keyword = typeof keywordRaw === 'string' ? keywordRaw.trim().toLowerCase() : '';
    const views = await this.ViewDef.find().order('id', 'asc');
    const formNames = await this.loadFormNames();
    return views
      .filter((view) => !view.isDeleted)
      .filter((view) => !keyword || view.name.toLowerCase().includes(keyword))
      .map((view) => this.toViewItem(view, formNames));
  }

  /** 视图定义详情（已软删视为不存在） */
  async getView(rawId: unknown): Promise<ViewItem> {
    const view = await this.getActiveView(rawId);
    return this.toViewItem(view, await this.loadFormNames());
  }

  /** 取未软删的视图定义模型（数据查询/菜单目标校验复用） */
  async getActiveView(rawId: unknown): Promise<ViewDef> {
    const id = parseViewId(rawId);
    const view = await this.ViewDef.findOne({ id });
    if (!view || view.isDeleted) {
      throw new ApiError(404, '视图不存在');
    }
    return view;
  }

  /** 新建视图：校验数据源表单 → 规范化列/搜索项/分页大小 → 落库 */
  async createView(input: unknown): Promise<ViewItem> {
    const payload = requireViewObject(input);
    const name = parseViewName(payload.name);
    const formId = parseViewFormId(payload.formId);
    const fields = await this.loadFormFields(formId);
    const columns =
      payload.columns === undefined || payload.columns === null
        ? defaultViewColumns(fields)
        : normalizeViewColumns(payload.columns, fields);
    const searchItems =
      payload.searchItems === undefined || payload.searchItems === null
        ? []
        : normalizeViewSearchItems(payload.searchItems, fields);
    const pageSize = parseViewPageSize(payload.pageSize ?? DEFAULT_VIEW_PAGE_SIZE);

    const created = await this.ViewDef.create({
      name,
      formId,
      columns,
      searchItems,
      pageSize,
      isDeleted: false,
    });
    return this.getView(Number(created.id));
  }

  /**
   * 编辑视图：名称/数据源表单/列/搜索项/分页大小，提交的配置按数据源表单字段元数据重新校验；
   * 切换数据源表单时既有列与搜索项也按新表单重新校验。
   */
  async updateView(rawId: unknown, input: unknown): Promise<ViewItem> {
    const payload = requireViewObject(input);
    const view = await this.getActiveView(rawId);
    const changes: Partial<{
      name: string;
      formId: number;
      columns: ViewColumn[];
      searchItems: ViewSearchItem[];
      pageSize: number;
    }> = {};

    if ('name' in payload) {
      changes.name = parseViewName(payload.name);
    }

    let fields: FormField[] | null = null;
    let formChanged = false;
    if ('formId' in payload) {
      const formId = parseViewFormId(payload.formId);
      fields = await this.loadFormFields(formId);
      changes.formId = formId;
      formChanged = formChanged || formId !== Number(view.formId);
    }
    const touchesConfig = 'columns' in payload || 'searchItems' in payload || formChanged;
    if (touchesConfig && !fields) {
      fields = await this.loadFormFields(Number(view.formId));
    }

    if (fields) {
      if ('columns' in payload) {
        changes.columns =
          payload.columns === undefined || payload.columns === null
            ? defaultViewColumns(fields)
            : normalizeViewColumns(payload.columns, fields);
      } else if (formChanged) {
        changes.columns = normalizeViewColumns(readJsonArray(view.columns), fields);
      }
      if ('searchItems' in payload) {
        changes.searchItems =
          payload.searchItems === undefined || payload.searchItems === null
            ? []
            : normalizeViewSearchItems(payload.searchItems, fields);
      } else if (formChanged) {
        changes.searchItems = normalizeViewSearchItems(readJsonArray(view.searchItems), fields);
      }
    }

    if ('pageSize' in payload) {
      changes.pageSize = parseViewPageSize(payload.pageSize);
    }
    if (Object.keys(changes).length > 0) {
      await this.ViewDef.update({ id: view.id }, changes);
    }
    return this.getView(Number(view.id));
  }

  /** 删除视图（软删） */
  async deleteView(rawId: unknown): Promise<void> {
    const view = await this.getActiveView(rawId);
    await this.ViewDef.update({ id: view.id }, { isDeleted: true });
  }

  /**
   * 视图数据查询：按视图数据源表单分页查询业务记录（排除软删，默认按主表创建时间倒序）。
   * - pageSize 未传时使用视图配置的分页大小；
   * - filters 可为数组或 JSON 字符串（查询串传入），结构化筛选按字段白名单校验后参数化查询（多条件 AND）。
   */
  async queryViewData(
    rawViewId: unknown,
    query: { page?: unknown; pageSize?: unknown; filters?: unknown } = {},
  ): Promise<FormRecordPage> {
    const view = await this.getActiveView(rawViewId);
    let filters: unknown = query.filters;
    if (typeof filters === 'string') {
      const text = filters.trim();
      if (!text) {
        filters = [];
      } else {
        try {
          filters = JSON.parse(text);
        } catch {
          throw new ApiError(400, '筛选条件格式错误');
        }
      }
    }
    return this.formRecordService.queryRecords(Number(view.formId), {
      page: query.page,
      pageSize: query.pageSize,
      defaultPageSize: Number(view.pageSize),
      filters,
    });
  }

  /** 视图设计器候选项：未删除表单及其字段元数据 */
  async listFormOptions(): Promise<ViewFormOption[]> {
    const forms = await this.formService.listForms();
    return forms.map((form) => ({ id: form.id, name: form.name, fields: form.fields }));
  }

  /** 视图下拉候选项（菜单管理选择目标视图）：未删除视图按 id 升序 */
  async listViewOptions(): Promise<ViewOption[]> {
    const views = await this.ViewDef.find().order('id', 'asc');
    return views.filter((view) => !view.isDeleted).map((view) => ({ id: Number(view.id), name: view.name }));
  }

  /** 数据源表单须存在且未软删；返回字段元数据供白名单校验 */
  private async loadFormFields(formId: number): Promise<FormField[]> {
    const form = await this.FormDef.findOne({ id: formId });
    if (!form || form.isDeleted) {
      throw new ApiError(400, '目标表单不存在');
    }
    return this.formService.toFormItem(form).fields;
  }

  private async loadFormNames(): Promise<Map<number, string>> {
    const forms = await this.FormDef.find();
    return new Map(forms.map((form) => [Number(form.id), form.name]));
  }

  private toViewItem(view: ViewDef, formNames?: Map<number, string>): ViewItem {
    const formId = Number(view.formId);
    return {
      id: Number(view.id),
      name: view.name,
      formId,
      formName: formNames?.get(formId) ?? null,
      columns: readJsonArray<ViewColumn>(view.columns),
      searchItems: readJsonArray<ViewSearchItem>(view.searchItems),
      pageSize: Number(view.pageSize),
      createdAt: formatDateTime(view.createdAt),
      updatedAt: formatDateTime(view.updatedAt),
    };
  }
}
