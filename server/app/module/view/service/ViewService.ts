import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { requireObject } from '../../../lib/validation.ts';
import type { FormField } from '../../form/lib/schema.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { FormRecordService, type FormRecordPage, type RecordQueryJoin } from '../../form/service/FormRecordService.ts';
import { FormService, type FormItem } from '../../form/service/FormService.ts';
import { SysButton, type ButtonPosition } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { requestApiDataSource, resolveApiSearchParams } from '../lib/api-proxy.ts';
import {
  DEFAULT_VIEW_PAGE_SIZE,
  defaultViewColumns,
  normalizeApiColumns,
  normalizeApiSearchItems,
  normalizeViewColumns,
  normalizeViewSearchItems,
  parseApiConfig,
  parseViewFormId,
  parseViewName,
  parseViewPageSize,
  parseViewSourceType,
  type ViewApiConfig,
  type ViewColumn,
  type ViewSearchItem,
  type ViewSourceType,
} from '../lib/view-schema.ts';
import { ViewDef } from '../model/ViewDef.ts';

export interface ViewItem {
  id: number;
  name: string;
  sourceType: ViewSourceType;
  formId: number | null;
  formName: string | null;
  apiConfig: ViewApiConfig | null;
  columns: ViewColumn[];
  searchItems: ViewSearchItem[];
  /** 组合视图（join）可用的被关联表单字段元数据（合成名 relation.target；其他数据源为空数组） */
  joinedFields: FormField[];
  pageSize: number;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 视图数据查询分页结果（single/join 为表单记录，api 为外部接口映射后的记录行） */
export interface ViewDataPage {
  list: Array<Record<string, unknown>>;
  total: number;
  page: number;
  pageSize: number;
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

/** 视图运行时自定义按钮（绑定到视图或其视图菜单的可见自定义按钮配置，按授权码过滤前） */
export interface ViewRuntimeButton {
  configId: number;
  buttonId: number;
  /** 生效显示名称（本地覆盖优先，否则取按钮定义名称） */
  label: string;
  /** 生效图标（本地覆盖优先，否则取按钮定义图标） */
  icon: string;
  /** 按钮权限码（自定义按钮即按钮定义 code） */
  code: string;
  /** 按钮定义保存的用户脚本（可为空） */
  script: string | null;
  position: ButtonPosition;
  sort: number;
}

const RUNTIME_BUTTON_POSITIONS: readonly ButtonPosition[] = [
  'toolbar',
  'row',
  'formFooter',
  'formInline',
  'flowAction',
];

/** 组合视图（join）中可用的关联：主表单关联字段 → 被关联表单元数据 */
export interface JoinRelation {
  relationField: FormField;
  targetForm: FormItem;
}

/** 组合视图字段解析结果 */
export interface JoinResolution {
  /** 可寻址字段：主表单字段 + 被关联表单未隐藏字段（合成名 `relation.target`，标签 `主字段 / 目标字段`） */
  fields: FormField[];
  joinedFields: FormField[];
  relations: Map<string, JoinRelation>;
  /** 字段不存在时说明具体原因（关联字段不存在/非关联字段/隐藏/目标表单已删除/被关联字段不存在/隐藏） */
  explain: (name: string) => string | null;
}

function parseViewId(rawId: unknown): number {
  const id = typeof rawId === 'number' ? rawId : Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(404, '视图不存在');
  }
  return id;
}

function viewSourceTypeOf(view: ViewDef): ViewSourceType {
  const raw = view.sourceType as unknown;
  return raw === 'join' || raw === 'api' ? raw : 'single';
}

function formIdOf(view: ViewDef): number | null {
  if (view.formId === null || view.formId === undefined) {
    return null;
  }
  return Number(view.formId);
}

function readJsonObject<T>(raw: unknown): T | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as T;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as T) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 视图定义服务：视图 CRUD 与数据查询。
 * 数据源支持单个表单（single）、组合多个表单（join，主表单关联字段自动 LEFT JOIN 被关联表单）与自定义 API（api）。
 * 列与搜索项按数据源元数据做白名单校验；删除为软删。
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

  /**
   * 视图设计列表（统一分页形状，排除已软删，按 id 升序）：
   * `keyword` 按视图名称模糊搜索（忽略大小写与首尾空白）；`formId` 按绑定目标表单（数据源）筛选
   * （`formId` 为 null 不筛选，api 数据源视图 formId 为 null 不匹配任何表单筛选）；未传分页参数按默认分页返回。
   */
  async listViews(query: ListQuery, formId: number | null = null): Promise<ListPage<ViewItem>> {
    const keyword = query.keyword.toLowerCase();
    const views = await this.ViewDef.find().order('id', 'asc');
    const formNames = await this.loadFormNames();
    const formCache = new Map<number, FormItem | null>();
    const filtered = views.filter((view) => {
      if (view.isDeleted) {
        return false;
      }
      if (keyword && !view.name.toLowerCase().includes(keyword)) {
        return false;
      }
      if (formId !== null && formIdOf(view) !== formId) {
        return false;
      }
      return true;
    });
    const items: ViewItem[] = [];
    for (const view of filtered) {
      items.push(await this.toViewItem(view, formCache, formNames));
    }
    return paginate(items, query);
  }

  /** 视图定义详情（已软删视为不存在） */
  async getView(rawId: unknown): Promise<ViewItem> {
    const view = await this.getActiveView(rawId);
    return this.toViewItem(view, new Map(), await this.loadFormNames());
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

  /** 新建视图：按数据源类型校验配置（single/join 按表单字段元数据，api 按 API 配置规则）→ 落库 */
  async createView(input: unknown): Promise<ViewItem> {
    const payload = requireObject(input);
    const name = parseViewName(payload.name);
    const sourceType = parseViewSourceType(payload.sourceType, 'single');
    const pageSize = parseViewPageSize(payload.pageSize ?? DEFAULT_VIEW_PAGE_SIZE);

    if (sourceType === 'api') {
      if (payload.formId !== undefined && payload.formId !== null && payload.formId !== '') {
        throw new ApiError(400, '自定义 API 数据源不能指定表单');
      }
      const apiConfig = parseApiConfig(payload.apiConfig);
      const columns =
        payload.columns === undefined || payload.columns === null ? [] : normalizeApiColumns(payload.columns);
      const searchItems =
        payload.searchItems === undefined || payload.searchItems === null
          ? []
          : normalizeApiSearchItems(payload.searchItems);
      const created = await this.ViewDef.create({
        name,
        sourceType,
        formId: null,
        apiConfig,
        columns,
        searchItems,
        pageSize,
        isDeleted: false,
      });
      return this.getView(Number(created.id));
    }

    const formId = parseViewFormId(payload.formId);
    const meta = await this.loadActiveFormMeta(formId);
    let columns: ViewColumn[];
    let searchItems: ViewSearchItem[];
    if (sourceType === 'join') {
      const resolution = await this.resolveJoinFields(meta);
      columns =
        payload.columns === undefined || payload.columns === null
          ? defaultViewColumns(meta.fields)
          : normalizeViewColumns(payload.columns, resolution.fields, joinMissingMessage('列字段', resolution));
      searchItems =
        payload.searchItems === undefined || payload.searchItems === null
          ? []
          : normalizeViewSearchItems(
              payload.searchItems,
              resolution.fields,
              joinMissingMessage('搜索项字段', resolution),
            );
    } else {
      columns =
        payload.columns === undefined || payload.columns === null
          ? defaultViewColumns(meta.fields)
          : normalizeViewColumns(payload.columns, meta.fields);
      searchItems =
        payload.searchItems === undefined || payload.searchItems === null
          ? []
          : normalizeViewSearchItems(payload.searchItems, meta.fields);
    }

    const created = await this.ViewDef.create({
      name,
      sourceType,
      formId,
      apiConfig: null,
      columns,
      searchItems,
      pageSize,
      isDeleted: false,
    });
    return this.getView(Number(created.id));
  }

  /**
   * 编辑视图：名称/数据源类型/数据源表单/API 配置/列/搜索项/分页大小。
   * 切换数据源类型或表单、或提交列/搜索项时按新数据源规则重新校验既有配置；非法配置被拒且原配置保持不变。
   */
  async updateView(rawId: unknown, input: unknown): Promise<ViewItem> {
    const payload = requireObject(input);
    const view = await this.getActiveView(rawId);
    const currentSourceType = viewSourceTypeOf(view);
    const currentFormId = formIdOf(view);
    const nextSourceType =
      'sourceType' in payload ? parseViewSourceType(payload.sourceType, 'single') : currentSourceType;

    const changes: Partial<{
      name: string;
      sourceType: ViewSourceType;
      formId: number | null;
      apiConfig: ViewApiConfig | null;
      columns: ViewColumn[];
      searchItems: ViewSearchItem[];
      pageSize: number;
    }> = {};

    if ('name' in payload) {
      changes.name = parseViewName(payload.name);
    }

    let nextFormId: number | null;
    if (nextSourceType === 'api') {
      if (payload.formId !== undefined && payload.formId !== null && payload.formId !== '') {
        throw new ApiError(400, '自定义 API 数据源不能指定表单');
      }
      nextFormId = null;
    } else if ('formId' in payload && payload.formId !== undefined && payload.formId !== null) {
      nextFormId = parseViewFormId(payload.formId);
    } else if (currentFormId !== null) {
      nextFormId = currentFormId;
    } else {
      throw new ApiError(400, '请选择数据源表单');
    }

    let nextApiConfig: ViewApiConfig | null = null;
    if (nextSourceType === 'api') {
      if ('apiConfig' in payload) {
        nextApiConfig = parseApiConfig(payload.apiConfig);
      } else if (currentSourceType === 'api' && view.apiConfig) {
        nextApiConfig = parseApiConfig(readJsonObject(view.apiConfig));
      } else {
        throw new ApiError(400, '请配置 API 数据源');
      }
    }

    const sourceChanged = nextSourceType !== currentSourceType || nextFormId !== currentFormId;
    if (sourceChanged) {
      changes.sourceType = nextSourceType;
      changes.formId = nextFormId;
      changes.apiConfig = nextApiConfig;
    } else if (nextSourceType === 'api' && 'apiConfig' in payload) {
      changes.apiConfig = nextApiConfig;
    }

    const touchesConfig = 'columns' in payload || 'searchItems' in payload || sourceChanged;
    if (nextSourceType === 'api') {
      if (touchesConfig) {
        if ('columns' in payload) {
          changes.columns =
            payload.columns === undefined || payload.columns === null ? [] : normalizeApiColumns(payload.columns);
        } else if (sourceChanged) {
          changes.columns = normalizeApiColumns(readJsonArray(view.columns));
        }
        if ('searchItems' in payload) {
          changes.searchItems =
            payload.searchItems === undefined || payload.searchItems === null
              ? []
              : normalizeApiSearchItems(payload.searchItems);
        } else if (sourceChanged) {
          changes.searchItems = normalizeApiSearchItems(readJsonArray(view.searchItems));
        }
      }
    } else if (touchesConfig) {
      const meta = await this.loadActiveFormMeta(nextFormId as number);
      let fields: FormField[];
      let columnMissing: ((displayName: string) => string | null) | undefined;
      let searchMissing: ((displayName: string) => string | null) | undefined;
      if (nextSourceType === 'join') {
        const resolution = await this.resolveJoinFields(meta);
        fields = resolution.fields;
        columnMissing = joinMissingMessage('列字段', resolution);
        searchMissing = joinMissingMessage('搜索项字段', resolution);
      } else {
        fields = meta.fields;
      }
      if ('columns' in payload) {
        changes.columns =
          payload.columns === undefined || payload.columns === null
            ? defaultViewColumns(meta.fields)
            : normalizeViewColumns(payload.columns, fields, columnMissing);
      } else if (sourceChanged) {
        changes.columns = normalizeViewColumns(readJsonArray(view.columns), fields, columnMissing);
      }
      if ('searchItems' in payload) {
        changes.searchItems =
          payload.searchItems === undefined || payload.searchItems === null
            ? []
            : normalizeViewSearchItems(payload.searchItems, fields, searchMissing);
      } else if (sourceChanged) {
        changes.searchItems = normalizeViewSearchItems(readJsonArray(view.searchItems), fields, searchMissing);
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
   * 批量删除视图（整批原子软删）：先校验全部 id 存在且未软删，
   * 任一不可删则整批失败并返回具体原因（404「视图不存在（ID：x）」），校验通过后再逐个软删。
   */
  async batchDeleteViews(input: unknown): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const views: ViewDef[] = [];
    for (const id of ids) {
      const view = await this.ViewDef.findOne({ id });
      if (!view || view.isDeleted) {
        throw new ApiError(404, `视图不存在（ID：${id}）`);
      }
      views.push(view);
    }
    for (const view of views) {
      await this.ViewDef.update({ id: view.id }, { isDeleted: true });
    }
  }

  /**
   * 视图数据查询（排除软删）：
   * - single：按主表单分页查询（默认按主表创建时间倒序）；
   * - join：主表单 LEFT JOIN 关联表单，被关联字段以 `relation.target` 返回并可筛选；
   * - api：校验筛选条件为已配置搜索项后交由后端代理请求外部接口，按 JSON Path 映射为 { list, total, page, pageSize }。
   * pageSize 未传时使用视图配置的分页大小；filters 可为数组或 JSON 字符串（多条件 AND）。
   */
  async queryViewData(
    rawViewId: unknown,
    query: { page?: unknown; pageSize?: unknown; filters?: unknown } = {},
  ): Promise<ViewDataPage> {
    const view = await this.getActiveView(rawViewId);
    const sourceType = viewSourceTypeOf(view);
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
    if (sourceType === 'api') {
      return this.queryApiView(view, query, filters);
    }
    if (sourceType === 'join') {
      return this.queryJoinView(view, query, filters);
    }
    return this.formRecordService.queryRecords(Number(view.formId), {
      page: query.page,
      pageSize: query.pageSize,
      defaultPageSize: Number(view.pageSize),
      filters,
    });
  }

  /** 自定义 API 数据源查询：校验分页与筛选（白名单）→ 后端代理请求 → 映射为 { list, total, page, pageSize } */
  private async queryApiView(
    view: ViewDef,
    query: { page?: unknown; pageSize?: unknown },
    filters: unknown,
  ): Promise<ViewDataPage> {
    const apiConfig = parseApiConfig(readJsonObject(view.apiConfig));
    const page = parsePageParam(query.page, 1, Number.MAX_SAFE_INTEGER);
    const pageSize = parsePageParam(query.pageSize, Number(view.pageSize), MAX_VIEW_PAGE_SIZE);
    const searchItems = readJsonArray<ViewSearchItem>(view.searchItems);
    const search = resolveApiSearchParams(filters, searchItems);
    const result = await requestApiDataSource(apiConfig, { page, pageSize, search });
    return { list: result.list, total: result.total, page, pageSize };
  }

  /**
   * 组合多个表单（join）数据查询：主表单 LEFT JOIN 其关联表单（仅关联列/搜索项/筛选引用到的被关联字段），
   * 被关联字段以 `relationField.targetField` 返回并可用于白名单筛选；主表软删排除、被关联记录软删带出 null。
   */
  private async queryJoinView(
    view: ViewDef,
    query: { page?: unknown; pageSize?: unknown },
    filters: unknown,
  ): Promise<FormRecordPage> {
    const formId = Number(view.formId);
    const meta = await this.loadActiveFormMeta(formId);
    const resolution = await this.resolveJoinFields(meta);
    const columns = readJsonArray<ViewColumn>(view.columns);
    const searchItems = readJsonArray<ViewSearchItem>(view.searchItems);

    const neededByRelation = new Map<string, Set<string>>();
    const addFieldRef = (raw: unknown): void => {
      if (typeof raw !== 'string') {
        return;
      }
      const dot = raw.indexOf('.');
      if (dot <= 0) {
        return;
      }
      const relationName = raw.slice(0, dot);
      const targetName = raw.slice(dot + 1);
      if (!relationName || !targetName) {
        return;
      }
      let names = neededByRelation.get(relationName);
      if (!names) {
        names = new Set<string>();
        neededByRelation.set(relationName, names);
      }
      names.add(targetName);
    };
    for (const column of columns) {
      addFieldRef(column?.field);
    }
    for (const item of searchItems) {
      addFieldRef(item?.field);
    }
    if (Array.isArray(filters)) {
      for (const entry of filters) {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          addFieldRef((entry as Record<string, unknown>).field);
        }
      }
    }

    const joins: RecordQueryJoin[] = [];
    for (const [relationName, targetNames] of neededByRelation) {
      const relation = resolution.relations.get(relationName);
      if (!relation) {
        // 关联字段已隐藏或目标表单已删除：不参与 JOIN，对应组合列为 null
        continue;
      }
      const fields = relation.targetForm.fields.filter((field) => targetNames.has(field.name) && !field.hidden);
      if (fields.length > 0) {
        joins.push({ relationField: relation.relationField, targetMeta: relation.targetForm, fields });
      }
    }

    return this.formRecordService.queryRecords(formId, {
      page: query.page,
      pageSize: query.pageSize,
      defaultPageSize: Number(view.pageSize),
      filters,
      joins,
    });
  }

  /** 视图设计器候选项：未删除表单及其字段元数据 */
  async listFormOptions(): Promise<ViewFormOption[]> {
    const forms = await this.formService.listAllForms();
    return forms.map((form) => ({ id: form.id, name: form.name, fields: form.fields }));
  }

  /** 视图下拉候选项（菜单管理选择目标视图）：未删除视图按 id 升序 */
  async listViewOptions(): Promise<ViewOption[]> {
    const views = await this.ViewDef.find().order('id', 'asc');
    return views.filter((view) => !view.isDeleted).map((view) => ({ id: Number(view.id), name: view.name }));
  }

  /**
   * 视图运行时自定义按钮：绑定到该视图（ownerType=view）或当前视图菜单（ownerType=menu）的按钮配置中，
   * 类型为自定义且可见的按钮（同一按钮定义去重，按排序值/配置 id 升序）。
   * 标准按钮由视图内置行操作承担，不在此返回；调用方按当前用户按钮权限码过滤。
   */
  async listRuntimeButtons(rawViewId: unknown, rawMenuId?: unknown): Promise<ViewRuntimeButton[]> {
    const viewId = typeof rawViewId === 'number' ? rawViewId : Number(rawViewId);
    if (!Number.isInteger(viewId) || viewId <= 0) {
      throw new ApiError(400, '视图 ID 不合法');
    }
    let menuId: number | null = null;
    if (rawMenuId !== undefined && rawMenuId !== null && rawMenuId !== '') {
      menuId = typeof rawMenuId === 'number' ? rawMenuId : Number(rawMenuId);
      if (!Number.isInteger(menuId) || menuId <= 0) {
        throw new ApiError(400, '菜单 ID 不合法');
      }
    }
    const allConfigs = await SysMenuButton.find();
    const configs = allConfigs
      .filter((config) => {
        if (config.ownerType === 'view' && Number(config.ownerId) === viewId) {
          return true;
        }
        return menuId !== null && config.ownerType === 'menu' && Number(config.ownerId) === menuId;
      })
      .sort((a, b) => Number(a.sort) - Number(b.sort) || Number(a.id) - Number(b.id));
    if (configs.length === 0) {
      return [];
    }
    const buttons = await SysButton.find();
    const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
    const items: ViewRuntimeButton[] = [];
    const seenButtonIds = new Set<number>();
    for (const config of configs) {
      const button = buttonById.get(Number(config.buttonId));
      if (!button || button.type !== 'custom' || config.visible === false) {
        continue;
      }
      const buttonId = Number(button.id);
      if (seenButtonIds.has(buttonId)) {
        continue;
      }
      seenButtonIds.add(buttonId);
      const fallbackPosition = RUNTIME_BUTTON_POSITIONS.includes(button.position as ButtonPosition)
        ? (button.position as ButtonPosition)
        : 'toolbar';
      const position = RUNTIME_BUTTON_POSITIONS.includes(config.position as ButtonPosition)
        ? (config.position as ButtonPosition)
        : fallbackPosition;
      items.push({
        configId: Number(config.id),
        buttonId,
        label: config.label ?? button.name,
        icon: config.icon ?? button.icon ?? '',
        code: button.code,
        script: button.script ?? null,
        position,
        sort: Number(config.sort),
      });
    }
    return items;
  }

  /** 数据源表单须存在且未软删；返回表单元数据供白名单校验 */
  private async loadActiveFormMeta(formId: number): Promise<FormItem> {
    const form = await this.FormDef.findOne({ id: formId });
    if (!form || form.isDeleted) {
      throw new ApiError(400, '目标表单不存在');
    }
    return this.formService.toFormItem(form);
  }

  /** 读取未删除表单元数据（带缓存；已删除/不存在返回 null，用于组合字段解析） */
  private async loadFormMetaCached(formId: number, cache: Map<number, FormItem | null>): Promise<FormItem | null> {
    if (cache.has(formId)) {
      return cache.get(formId) ?? null;
    }
    const def = await this.FormDef.findOne({ id: formId });
    const meta = def && !def.isDeleted ? this.formService.toFormItem(def) : null;
    cache.set(formId, meta);
    return meta;
  }

  /**
   * 解析主表单的关联表单字段：每个有效关联字段（未隐藏、目标表单存在且未删除）自动带出目标表单未隐藏字段，
   * 合成寻址名为 `关联字段名.目标字段名`、标签为 `关联字段标签 / 目标字段标签`；并给出缺失字段的具体原因。
   */
  private async resolveJoinFields(
    mainMeta: FormItem,
    cache: Map<number, FormItem | null> = new Map(),
  ): Promise<JoinResolution> {
    const mainFieldMap = new Map(mainMeta.fields.map((field) => [field.name, field]));
    const relations = new Map<string, JoinRelation>();
    const joinedFields: FormField[] = [];
    const relationIssues = new Map<string, string>();

    for (const field of mainMeta.fields) {
      if (field.type !== 'relation') {
        continue;
      }
      if (field.hidden) {
        relationIssues.set(field.name, `关联字段「${field.label}」已隐藏`);
        continue;
      }
      if (!field.targetFormId) {
        relationIssues.set(field.name, `关联字段「${field.label}」未配置目标表单`);
        continue;
      }
      const targetForm = await this.loadFormMetaCached(field.targetFormId, cache);
      if (!targetForm) {
        relationIssues.set(field.name, `关联字段「${field.label}」的目标表单不存在或已删除`);
        continue;
      }
      relations.set(field.name, { relationField: field, targetForm });
      for (const targetField of targetForm.fields) {
        if (targetField.hidden) {
          continue;
        }
        joinedFields.push({
          ...targetField,
          name: `${field.name}.${targetField.name}`,
          label: `${field.label} / ${targetField.label}`,
        });
      }
    }

    const explain = (rawName: string): string | null => {
      const name = rawName.trim();
      const dot = name.indexOf('.');
      if (dot <= 0) {
        return null;
      }
      const relationName = name.slice(0, dot);
      const targetName = name.slice(dot + 1);
      if (!targetName || targetName.includes('.')) {
        return '字段格式不合法';
      }
      const relationField = mainFieldMap.get(relationName);
      if (!relationField) {
        return `主表单不存在关联字段「${relationName}」`;
      }
      if (relationField.type !== 'relation') {
        return `「${relationName}」不是关联表单字段`;
      }
      const issue = relationIssues.get(relationName);
      if (issue) {
        return issue;
      }
      const relation = relations.get(relationName);
      if (!relation) {
        return `关联字段「${relationField.label}」不可用`;
      }
      const targetField = relation.targetForm.fields.find((field) => field.name === targetName);
      if (!targetField) {
        return `关联表单「${relation.targetForm.name}」中不存在字段「${targetName}」`;
      }
      if (targetField.hidden) {
        return `关联表单「${relation.targetForm.name}」的字段「${targetField.label}」已隐藏`;
      }
      return null;
    };

    return { fields: [...mainMeta.fields, ...joinedFields], joinedFields, relations, explain };
  }

  private async loadFormNames(): Promise<Map<number, string>> {
    const forms = await this.FormDef.find();
    return new Map(forms.map((form) => [Number(form.id), form.name]));
  }

  private async toViewItem(
    view: ViewDef,
    formCache: Map<number, FormItem | null>,
    formNames?: Map<number, string>,
  ): Promise<ViewItem> {
    const sourceType = viewSourceTypeOf(view);
    const formId = formIdOf(view);
    let joinedFields: FormField[] = [];
    if (sourceType === 'join' && formId !== null) {
      const meta = await this.loadFormMetaCached(formId, formCache);
      if (meta) {
        joinedFields = (await this.resolveJoinFields(meta, formCache)).joinedFields;
      }
    }
    let apiConfig: ViewApiConfig | null = null;
    if (sourceType === 'api') {
      apiConfig = readJsonObject<ViewApiConfig>(view.apiConfig);
    }
    return {
      id: Number(view.id),
      name: view.name,
      sourceType,
      formId,
      formName: formId === null ? null : (formNames?.get(formId) ?? formCache.get(formId)?.name ?? null),
      apiConfig,
      columns: readJsonArray<ViewColumn>(view.columns),
      searchItems: readJsonArray<ViewSearchItem>(view.searchItems),
      joinedFields,
      pageSize: Number(view.pageSize),
      createdAt: formatDateTime(view.createdAt),
      updatedAt: formatDateTime(view.updatedAt),
    };
  }
}

const MAX_VIEW_PAGE_SIZE = 100;

function parsePageParam(raw: unknown, fallback: number, max: number): number {
  if (raw === undefined || raw === null || raw === '') {
    return fallback;
  }
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new ApiError(400, '分页参数不合法');
  }
  return value;
}

function joinMissingMessage(
  prefix: '列字段' | '搜索项字段',
  resolution: JoinResolution,
): (displayName: string) => string | null {
  return (displayName) => {
    const reason = resolution.explain(displayName);
    return reason ? `${prefix}「${displayName}」不存在：${reason}` : null;
  };
}
