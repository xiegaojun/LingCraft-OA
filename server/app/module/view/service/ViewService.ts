import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { requireObject } from '../../../lib/validation.ts';
import type { FormField } from '../../form/lib/schema.ts';
import {
  derivedDisplayFieldSpecs,
  systemFormFields,
  VIEW_SYSTEM_FIELDS,
  type DerivedFieldSpec,
  type SystemFieldDef,
} from '../../form/lib/display-fields.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { FormRecordService, type FormRecordPage, type RecordQueryJoin } from '../../form/service/FormRecordService.ts';
import { FormService, type FormItem } from '../../form/service/FormService.ts';
import { SysButton, type ButtonPosition } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { requestApiDataSource, resolveApiSearchParams } from '../lib/api-proxy.ts';
import {
  DEFAULT_VIEW_PAGE_SIZE,
  DEFAULT_VIEW_SELECTION_MODE,
  defaultViewColumns,
  normalizeApiColumns,
  normalizeApiSearchItems,
  normalizeViewColumns,
  normalizeViewSearchItems,
  parseApiConfig,
  parseSelectionMode,
  parseViewFormId,
  parseViewJoins,
  parseViewName,
  parseViewPageSize,
  parseViewSourceType,
  VIEW_SELECTION_MODES,
  type ViewApiConfig,
  type ViewColumn,
  type ViewJoin,
  type ViewSearchItem,
  type ViewSelectionMode,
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
  /** 显式关联关系配置（仅 join；空数组表示沿用旧的经关联表单字段自动 JOIN） */
  joins: ViewJoin[];
  /** 表格选择模式：none / single / multi */
  selectionMode: ViewSelectionMode;
  columns: ViewColumn[];
  searchItems: ViewSearchItem[];
  /** 组合视图（join）可用的被关联表单字段元数据（旧：relation.target；显式关联：alias.field；其他数据源为空数组） */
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

/** 组合视图的一个被关联表分组（旧：主表单关联字段；显式关联：别名） */
export interface ResolvedJoinGroup {
  /** 字段寻址前缀（旧：关联字段名；显式：别名） */
  prefix: string;
  /** 展示标签前缀（旧：关联字段标签；显式：别名） */
  label: string;
  targetMeta: FormItem;
  /** 主表连接列名（物理列） */
  leftField: string;
  /** 被关联表连接列名（物理列） */
  rightField: string;
}

/** 组合视图字段解析结果 */
export interface JoinResolution {
  /** explicit：显式关联配置；legacy：经关联表单字段自动 JOIN */
  mode: 'explicit' | 'legacy';
  /** 可寻址字段：主表字段 + 主表派生/系统字段 + 被关联表字段（含派生/系统字段） */
  fields: FormField[];
  joinedFields: FormField[];
  /** 被关联表分组（查询时据此生成 LEFT JOIN） */
  groups: ResolvedJoinGroup[];
  relations: Map<string, JoinRelation>;
  /** 字段不存在时说明具体原因 */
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

function viewSelectionModeOf(view: ViewDef): ViewSelectionMode {
  const raw = view.selectionMode as unknown;
  return typeof raw === 'string' && (VIEW_SELECTION_MODES as readonly string[]).includes(raw)
    ? (raw as ViewSelectionMode)
    : DEFAULT_VIEW_SELECTION_MODE;
}

function readViewJoins(view: ViewDef): ViewJoin[] {
  try {
    return parseViewJoins(readJsonArray(view.joins as unknown));
  } catch {
    return [];
  }
}

/** 单表单数据源的可寻址字段：业务字段 + 派生显示字段（Name/Names/Title）+ 系统字段 */
function mainAddressableFields(meta: FormItem): FormField[] {
  return [...meta.fields, ...derivedDisplayFieldSpecs(meta.fields).map((spec) => spec.field), ...systemFormFields()];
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
        joins: null,
        selectionMode: parseSelectionMode(payload.selectionMode),
        columns,
        searchItems,
        pageSize,
        isDeleted: false,
      });
      return this.getView(Number(created.id));
    }

    const formId = parseViewFormId(payload.formId);
    const meta = await this.loadActiveFormMeta(formId);
    const selectionMode = parseSelectionMode(payload.selectionMode);
    const joinsInput = parseViewJoins(payload.joins);
    if (sourceType !== 'join' && joinsInput.length > 0) {
      throw new ApiError(400, '仅组合多个表单数据源支持关联关系');
    }
    let columns: ViewColumn[];
    let searchItems: ViewSearchItem[];
    if (sourceType === 'join') {
      const resolution = await this.resolveJoinFields(meta, joinsInput);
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
      const fields = mainAddressableFields(meta);
      columns =
        payload.columns === undefined || payload.columns === null
          ? defaultViewColumns(meta.fields)
          : normalizeViewColumns(payload.columns, fields);
      searchItems =
        payload.searchItems === undefined || payload.searchItems === null
          ? []
          : normalizeViewSearchItems(payload.searchItems, fields);
    }

    const created = await this.ViewDef.create({
      name,
      sourceType,
      formId,
      apiConfig: null,
      joins: sourceType === 'join' ? joinsInput : null,
      selectionMode,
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
    const currentJoins = currentSourceType === 'join' ? readViewJoins(view) : [];
    const nextSourceType =
      'sourceType' in payload ? parseViewSourceType(payload.sourceType, 'single') : currentSourceType;

    const changes: Partial<{
      name: string;
      sourceType: ViewSourceType;
      formId: number | null;
      apiConfig: ViewApiConfig | null;
      joins: ViewJoin[] | null;
      selectionMode: ViewSelectionMode;
      columns: ViewColumn[];
      searchItems: ViewSearchItem[];
      pageSize: number;
    }> = {};

    if ('name' in payload) {
      changes.name = parseViewName(payload.name);
    }

    let nextJoins: ViewJoin[] = [];
    if (nextSourceType === 'join') {
      if ('joins' in payload) {
        nextJoins = parseViewJoins(payload.joins);
      } else if (currentSourceType === 'join') {
        nextJoins = currentJoins;
      }
    } else if ('joins' in payload) {
      const parsedJoins = parseViewJoins(payload.joins);
      if (parsedJoins.length > 0) {
        throw new ApiError(400, '仅组合多个表单数据源支持关联关系');
      }
    }
    const joinsChanged =
      nextSourceType === 'join'
        ? JSON.stringify(nextJoins) !== JSON.stringify(currentSourceType === 'join' ? currentJoins : [])
        : currentJoins.length > 0;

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
    if (sourceChanged || joinsChanged || 'joins' in payload) {
      changes.joins = nextSourceType === 'join' ? nextJoins : null;
    }
    if ('selectionMode' in payload) {
      changes.selectionMode = parseSelectionMode(payload.selectionMode);
    }

    const touchesConfig = 'columns' in payload || 'searchItems' in payload || sourceChanged || joinsChanged;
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
        const resolution = await this.resolveJoinFields(meta, nextJoins);
        fields = resolution.fields;
        columnMissing = joinMissingMessage('列字段', resolution);
        searchMissing = joinMissingMessage('搜索项字段', resolution);
      } else {
        fields = mainAddressableFields(meta);
      }
      if ('columns' in payload) {
        changes.columns =
          payload.columns === undefined || payload.columns === null
            ? defaultViewColumns(meta.fields)
            : normalizeViewColumns(payload.columns, fields, columnMissing);
      } else if (sourceChanged || joinsChanged) {
        changes.columns = normalizeViewColumns(readJsonArray(view.columns), fields, columnMissing);
      }
      if ('searchItems' in payload) {
        changes.searchItems =
          payload.searchItems === undefined || payload.searchItems === null
            ? []
            : normalizeViewSearchItems(payload.searchItems, fields, searchMissing);
      } else if (sourceChanged || joinsChanged) {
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
   * 组合多个表单（join）数据查询：
   * - 显式关联（joins 非空）：按配置生成参数化 LEFT JOIN（主表字段 = 被关联表字段），被关联字段按 `alias.field` 返回/筛选；
   * - 旧视图（joins 为空）：主表单 LEFT JOIN 其关联表单（经关联表单字段自动 JOIN），被关联字段以 `relationField.targetField` 寻址；
   * 仅带出列/搜索项/筛选引用到的被关联字段（含派生/系统字段），主表软删排除、被关联记录软删带出 null。
   */
  private async queryJoinView(
    view: ViewDef,
    query: { page?: unknown; pageSize?: unknown },
    filters: unknown,
  ): Promise<FormRecordPage> {
    const formId = Number(view.formId);
    const meta = await this.loadActiveFormMeta(formId);
    const resolution = await this.resolveJoinFields(meta, readViewJoins(view), new Map(), false);
    const columns = readJsonArray<ViewColumn>(view.columns);
    const searchItems = readJsonArray<ViewSearchItem>(view.searchItems);

    const neededByPrefix = new Map<string, Set<string>>();
    const addFieldRef = (raw: unknown): void => {
      if (typeof raw !== 'string') {
        return;
      }
      const dot = raw.indexOf('.');
      if (dot <= 0) {
        return;
      }
      const prefix = raw.slice(0, dot);
      const targetName = raw.slice(dot + 1);
      if (!prefix || !targetName) {
        return;
      }
      let names = neededByPrefix.get(prefix);
      if (!names) {
        names = new Set<string>();
        neededByPrefix.set(prefix, names);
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
    for (const [prefix, keys] of neededByPrefix) {
      const group = resolution.groups.find((item) => item.prefix === prefix);
      if (!group) {
        // 关联字段已隐藏 / 目标表单已删除 / 显式关联不可用：不参与 JOIN，对应组合列为 null
        continue;
      }
      const targetFields: FormField[] = [];
      const derived: DerivedFieldSpec[] = [];
      const system: SystemFieldDef[] = [];
      const derivedSpecs = derivedDisplayFieldSpecs(group.targetMeta.fields);
      for (const key of keys) {
        const targetField = group.targetMeta.fields.find((field) => field.name === key);
        if (targetField) {
          if (!targetField.hidden && targetField.type !== 'subform') {
            targetFields.push(targetField);
          }
          continue;
        }
        const derivedSpec = derivedSpecs.find((spec) => spec.field.name === key);
        if (derivedSpec) {
          derived.push(derivedSpec);
          continue;
        }
        const systemDef = VIEW_SYSTEM_FIELDS.find((def) => def.key === key);
        if (systemDef) {
          system.push(systemDef);
        }
      }
      if (targetFields.length > 0 || derived.length > 0 || system.length > 0) {
        joins.push({
          prefix: group.prefix,
          label: group.label,
          targetMeta: group.targetMeta,
          leftField: group.leftField,
          rightField: group.rightField,
          fields: targetFields,
          derived,
          system,
        });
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
   * 解析组合视图的被关联字段：
   * - 显式关联（joins 非空）：按配置校验并返回别名分组（`alias.field` 寻址，含系统字段与派生显示字段）；
   * - 旧视图（joins 为空）：经主表单关联表单字段自动带出目标表单未隐藏字段（`relation.target` 寻址）。
   * strict=true 时非法配置抛 400（保存校验）；strict=false 时不可用分组跳过（运行时读取/查询）。
   */
  private async resolveJoinFields(
    mainMeta: FormItem,
    rawJoins: ViewJoin[] = [],
    cache: Map<number, FormItem | null> = new Map(),
    strict = true,
  ): Promise<JoinResolution> {
    const mainDerived = derivedDisplayFieldSpecs(mainMeta.fields).map((spec) => spec.field);
    const mainSystem = systemFormFields();
    if (rawJoins.length > 0) {
      return this.resolveExplicitJoins(mainMeta, rawJoins, cache, strict, mainDerived, mainSystem);
    }

    const mainFieldMap = new Map(mainMeta.fields.map((field) => [field.name, field]));
    const relations = new Map<string, JoinRelation>();
    const groups: ResolvedJoinGroup[] = [];
    const joinedFields: FormField[] = [];
    const joinedExtended: FormField[] = [];
    const relationIssues = new Map<string, string>();
    const derivedByRelation = new Map<string, Set<string>>();
    const systemByRelation = new Map<string, Set<string>>();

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
      groups.push({
        prefix: field.name,
        label: field.label,
        targetMeta: targetForm,
        leftField: field.name,
        rightField: 'id',
      });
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
      // 旧组合视图同样允许被关联表的派生显示字段与系统字段（白名单）
      const derivedNames = new Set<string>();
      for (const spec of derivedDisplayFieldSpecs(targetForm.fields)) {
        derivedNames.add(spec.field.name);
        joinedExtended.push({
          ...spec.field,
          name: `${field.name}.${spec.field.name}`,
          label: `${field.label} / ${spec.field.label}`,
        });
      }
      derivedByRelation.set(field.name, derivedNames);
      const systemNames = new Set<string>();
      systemFormFields().forEach((synthetic, index) => {
        systemNames.add(synthetic.name);
        joinedExtended.push({
          ...synthetic,
          name: `${field.name}.${synthetic.name}`,
          label: `${field.label} / ${VIEW_SYSTEM_FIELDS[index].label}`,
        });
      });
      systemByRelation.set(field.name, systemNames);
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
        if (derivedByRelation.get(relationName)?.has(targetName) || systemByRelation.get(relationName)?.has(targetName)) {
          return null;
        }
        return `关联表单「${relation.targetForm.name}」中不存在字段「${targetName}」`;
      }
      if (targetField.hidden) {
        return `关联表单「${relation.targetForm.name}」的字段「${targetField.label}」已隐藏`;
      }
      return null;
    };

    return {
      mode: 'legacy',
      fields: [...mainMeta.fields, ...mainDerived, ...mainSystem, ...joinedFields, ...joinedExtended],
      joinedFields,
      groups,
      relations,
      explain,
    };
  }

  /** 显式关联解析：校验别名/被关联表单/连接字段，返回别名分组与可寻址字段（含派生/系统字段） */
  private async resolveExplicitJoins(
    mainMeta: FormItem,
    joins: ViewJoin[],
    cache: Map<number, FormItem | null>,
    strict: boolean,
    mainDerived: FormField[],
    mainSystem: FormField[],
  ): Promise<JoinResolution> {
    const fields: FormField[] = [...mainMeta.fields, ...mainDerived, ...mainSystem];
    const joinedFields: FormField[] = [];
    const groups: ResolvedJoinGroup[] = [];
    const issues = new Map<string, string>();
    const fail = (message: string): void => {
      if (strict) {
        throw new ApiError(400, message);
      }
    };
    /** 解析连接列（业务字段或系统列；返回物理列名与是否为子表单/隐藏等校验结果） */
    const resolveJoinColumn = (
      meta: FormItem,
      rawName: string,
    ): { column: string; field?: FormField; system?: SystemFieldDef } | null => {
      const field = meta.fields.find((item) => item.name === rawName);
      if (field) {
        return { column: field.name, field };
      }
      const forMeta = systemFormFields();
      const systemIndex = forMeta.findIndex((item) => item.name === rawName);
      if (systemIndex >= 0) {
        return { column: VIEW_SYSTEM_FIELDS[systemIndex].column, system: VIEW_SYSTEM_FIELDS[systemIndex] };
      }
      const byColumn = VIEW_SYSTEM_FIELDS.find((def) => def.column === rawName);
      if (byColumn) {
        return { column: byColumn.column, system: byColumn };
      }
      return null;
    };
    for (const join of joins) {
      const targetMeta = await this.loadFormMetaCached(join.formId, cache);
      if (!targetMeta) {
        fail(`关联关系「${join.alias}」的被关联表单不存在`);
        issues.set(join.alias, '被关联表单不存在或已删除');
        continue;
      }
      const leftResolved = resolveJoinColumn(mainMeta, join.leftField);
      if (!leftResolved) {
        fail(`关联关系「${join.alias}」的主表字段「${join.leftField}」不存在`);
        issues.set(join.alias, `主表字段「${join.leftField}」不存在`);
        continue;
      }
      if (leftResolved.field?.type === 'subform') {
        fail(`关联关系「${join.alias}」的主表字段「${join.leftField}」不支持子表单`);
        issues.set(join.alias, `主表字段「${join.leftField}」不支持子表单`);
        continue;
      }
      const rightResolved = resolveJoinColumn(targetMeta, join.rightField);
      if (!rightResolved) {
        fail(`关联关系「${join.alias}」的被关联表字段「${join.rightField}」不存在`);
        issues.set(join.alias, `被关联表字段「${join.rightField}」不存在`);
        continue;
      }
      if (rightResolved.field?.type === 'subform') {
        fail(`关联关系「${join.alias}」的被关联表字段「${join.rightField}」不支持子表单`);
        issues.set(join.alias, `被关联表字段「${join.rightField}」不支持子表单`);
        continue;
      }
      if (rightResolved.field?.hidden) {
        fail(`关联关系「${join.alias}」的被关联表字段「${join.rightField}」已隐藏`);
        issues.set(join.alias, `被关联表字段「${join.rightField}」已隐藏`);
        continue;
      }
      groups.push({
        prefix: join.alias,
        label: join.alias,
        targetMeta,
        leftField: leftResolved.column,
        rightField: rightResolved.column,
      });
      for (const targetField of targetMeta.fields) {
        if (targetField.hidden || targetField.type === 'subform') {
          continue;
        }
        const prefixed: FormField = {
          ...targetField,
          name: `${join.alias}.${targetField.name}`,
          label: `${join.alias} / ${targetField.label}`,
        };
        joinedFields.push(prefixed);
        fields.push(prefixed);
      }
      for (const spec of derivedDisplayFieldSpecs(targetMeta.fields)) {
        const prefixed: FormField = {
          ...spec.field,
          name: `${join.alias}.${spec.field.name}`,
          label: `${join.alias} / ${spec.field.label}`,
        };
        joinedFields.push(prefixed);
        fields.push(prefixed);
      }
      systemFormFields().forEach((synthetic, index) => {
        const prefixed: FormField = {
          ...synthetic,
          name: `${join.alias}.${synthetic.name}`,
          label: `${join.alias} / ${VIEW_SYSTEM_FIELDS[index].label}`,
        };
        joinedFields.push(prefixed);
        fields.push(prefixed);
      });
    }

    const explain = (rawName: string): string | null => {
      const name = rawName.trim();
      const dot = name.indexOf('.');
      if (dot <= 0) {
        return null;
      }
      const prefix = name.slice(0, dot);
      const targetName = name.slice(dot + 1);
      if (!targetName || targetName.includes('.')) {
        return '字段格式不合法';
      }
      const issue = issues.get(prefix);
      if (issue) {
        return issue;
      }
      const group = groups.find((item) => item.prefix === prefix);
      if (!group) {
        return `关联关系「${prefix}」未配置`;
      }
      const targetField = group.targetMeta.fields.find((field) => field.name === targetName);
      if (targetField) {
        if (targetField.hidden) {
          return `被关联表单「${group.targetMeta.name}」的字段「${targetField.label}」已隐藏`;
        }
        if (targetField.type === 'subform') {
          return `被关联表单「${group.targetMeta.name}」的字段「${targetField.label}」不支持子表单`;
        }
        return null;
      }
      if (
        derivedDisplayFieldSpecs(group.targetMeta.fields).some((spec) => spec.field.name === targetName) ||
        VIEW_SYSTEM_FIELDS.some((def) => def.key === targetName)
      ) {
        return null;
      }
      return `被关联表单「${group.targetMeta.name}」中不存在字段「${targetName}」`;
    };

    return {
      mode: 'explicit',
      fields,
      joinedFields,
      groups,
      relations: new Map(),
      explain,
    };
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
    const joins = sourceType === 'join' ? readViewJoins(view) : [];
    let joinedFields: FormField[] = [];
    if (sourceType === 'join' && formId !== null) {
      const meta = await this.loadFormMetaCached(formId, formCache);
      if (meta) {
        joinedFields = (await this.resolveJoinFields(meta, joins, formCache, false)).joinedFields;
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
      joins,
      selectionMode: viewSelectionModeOf(view),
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
