import { AccessLevel, Inject, SingletonProto } from 'egg';
import ExcelJS from 'exceljs';
import { ApiError } from '../../../lib/api_response.ts';
import { inlineCustomButtonCode, isInlineCustomButtonCode } from '../../../lib/button_codes.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { parseButtonEvents } from '../../../lib/script.ts';
import { parsePassthroughSort, parseTableSort, sortTableItems, type TableSortInput } from '../../../lib/table_sort.ts';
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
import {
  FormRecordService,
  type FormRecordPage,
  type RecordImportEntry,
  type RecordImportResult,
  type RecordQueryJoin,
} from '../../form/service/FormRecordService.ts';
import { FormService, type FormItem } from '../../form/service/FormService.ts';
import { SysButton, type ButtonPosition, type ButtonType } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { customButtonCode, effectiveButtonCode, standardButtonAction } from '../../perm/service/button_grants.ts';
import type { DataPermissionSubject } from '../../perm/service/DataPermissionService.ts';
import { requestApiDataSource, resolveApiSearchParams } from '../lib/api-proxy.ts';
import { parseImportWorkbook } from '../lib/view-import.ts';
import {
  DEFAULT_VIEW_BUTTON_ACTIONS,
  DEFAULT_VIEW_PAGE_SIZE,
  DEFAULT_VIEW_SELECTION_MODE,
  defaultViewColumns,
  isViewStandardAction,
  normalizeApiColumns,
  normalizeApiSearchItems,
  normalizeViewColumns,
  normalizeViewSearchItems,
  parseApiConfig,
  parseSelectionMode,
  parseViewButtonTemplateUrl,
  parseViewFormId,
  parseViewJoins,
  parseViewName,
  parseViewPageSize,
  parseViewSourceType,
  VIEW_BUTTON_POSITIONS,
  VIEW_CUSTOM_BUTTON_KEY_PATTERN,
  VIEW_SELECTION_MODES,
  VIEW_STANDARD_ACTIONS,
  type ViewApiConfig,
  type ViewButtonConfig,
  type ViewButtonPosition,
  type ViewColumn,
  type ViewJoin,
  type ViewSearchItem,
  type ViewSelectionMode,
  type ViewSourceType,
  type ViewStandardAction,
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
  /** 视图按钮配置（未配置时为默认按钮：新增/编辑/删除/查看） */
  buttons: ViewButtonConfig[];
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

export type ViewImportResult = RecordImportResult;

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

/** 视图运行时按钮（视图配置按钮 + 菜单按钮配置 + 兼容的视图级按钮配置，按授权码过滤前） */
export interface ViewRuntimeButton {
  /** 配置标识（标准按钮取按钮定义 id；内联自定义按钮取内部按钮定义 id；菜单/视图级旧配置取配置行 id） */
  configId: number;
  buttonId: number;
  /** 内联自定义按钮键（仅内联自定义按钮；标准/旧兼容按钮为 null） */
  key: string | null;
  /** 生效显示名称（本地覆盖优先，否则取按钮定义名称） */
  label: string;
  /** 生效图标（本地覆盖优先，否则取按钮定义图标） */
  icon: string;
  /** 生效权限码（标准按钮按菜单上下文 menu:<menuId>:<action>；内联自定义按钮 menu:<menuId>:custom:<key>；旧自定义按钮为定义 code） */
  code: string;
  /** 按钮类型：standard 内置语义动作 / custom 执行用户脚本或事件 */
  type: ButtonType;
  /** 标准按钮语义动作键（add/edit/delete/view/batchDelete 等）；自定义按钮为 null */
  action: string | null;
  /** 旧自定义按钮保存的用户脚本（可为空；内联自定义按钮为 null，脚本在 events 中） */
  script: string | null;
  /** 内联自定义按钮事件脚本（事件名 → 函数源码，仅 click）；标准/旧兼容按钮为 null */
  events: Record<string, string> | null;
  position: ButtonPosition;
  sort: number;
  /** 配置来源：view（视图按钮配置/默认按钮）/ menu（菜单按钮配置） */
  source: 'view' | 'menu';
  /** 「导入模板」按钮配置的模板地址（站内 /files/<uuid> 或外部 URL）；其它按钮为 null */
  templateUrl: string | null;
}

/** 视图设计器固定标准按钮选项（v3：固定 8 个） */
export interface ViewStandardButtonOption {
  buttonId: number;
  action: ViewStandardAction;
  name: string;
  icon: string;
  position: ViewButtonPosition;
  /** 新建视图默认带入（前 4 个） */
  default: boolean;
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

function viewButtonPositionOf(raw: unknown, fallback: ViewButtonPosition): ViewButtonPosition {
  return typeof raw === 'string' && (VIEW_BUTTON_POSITIONS as readonly string[]).includes(raw)
    ? (raw as ViewButtonPosition)
    : fallback;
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
   * 视图设计列表（统一分页形状，排除已软删，默认 createdAt 倒序最新在前）：
   * `keyword` 按视图名称模糊搜索（忽略大小写与首尾空白）；`formId` 按绑定目标表单（数据源）筛选
   * （`formId` 为 null 不筛选，api 数据源视图 formId 为 null 不匹配任何表单筛选）；支持白名单列排序，
   * 排序后再分页；未传分页参数按默认分页返回。
   */
  async listViews(
    query: ListQuery,
    formId: number | null = null,
    sortInput: TableSortInput = {},
  ): Promise<ListPage<ViewItem>> {
    const sort = parseTableSort(sortInput, {
      fields: {
        id: '`view_def`.`id`',
        name: '`view_def`.`name`',
        pageSize: '`view_def`.`page_size`',
        createdAt: '`view_def`.`created_at`',
        updatedAt: '`view_def`.`updated_at`',
      },
      tiebreakers: ['`view_def`.`id`'],
    });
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
    const sorted = sortTableItems(items, sort, {
      id: (view) => view.id,
      name: (view) => view.name,
      pageSize: (view) => view.pageSize,
      createdAt: (view) => view.createdAt,
      updatedAt: (view) => view.updatedAt,
    });
    return paginate(sorted, query);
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
    const buttons = await this.parseViewButtons(payload.buttons);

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
        buttons,
        pageSize,
        isDeleted: false,
      });
      if (buttons !== null) {
        await this.syncViewButtonConfigs(Number(created.id), buttons);
      }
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
      buttons,
      pageSize,
      isDeleted: false,
    });
    if (buttons !== null) {
      await this.syncViewButtonConfigs(Number(created.id), buttons);
    }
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
      buttons: ViewButtonConfig[] | null;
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
    if ('buttons' in payload) {
      changes.buttons = await this.parseViewButtons(payload.buttons);
    }
    if (Object.keys(changes).length > 0) {
      await this.ViewDef.update({ id: view.id }, changes);
      if ('buttons' in payload) {
        await this.syncViewButtonConfigs(Number(view.id), changes.buttons ?? null);
      }
    }
    return this.getView(Number(view.id));
  }

  /**
   * 同步视图标准按钮配置到菜单按钮配置表（ownerType=view）：供角色权限树聚合授权与权限码计算；
   * - 批量删除与删除共用权限码，不单独生成配置行（若配置了批量删除但未配置删除，则补齐删除授权行，角色树不单列批量删除）；
   * - 按按钮定义 id 幂等 upsert（保留既有配置行 id 以维持角色授权）；移除不再配置的按钮行并清理其角色授权；
   * - configs 为 null（视图未显式配置/重置默认）时清理视图级配置行，回退旧默认兼容逻辑。
   */
  private async syncViewButtonConfigs(viewId: number, configs: ViewButtonConfig[] | null): Promise<void> {
    const existing = await SysMenuButton.find({ ownerType: 'view', ownerId: viewId });
    if (configs === null) {
      for (const row of existing) {
        await SysRoleButton.remove({ configId: Number(row.id) }, true);
        await SysMenuButton.remove({ id: row.id }, true);
      }
      return;
    }
    const buttons = await SysButton.find();
    const { byAction } = this.indexStandardButtons(buttons);
    const deleteDef = byAction.get('delete');
    const desired = new Map<
      number,
      { buttonId: number; label: string | null; icon: string | null; position: string; visible: boolean; sort: number }
    >();
    let batchDeleteSort: number | null = null;
    for (const config of [...configs].sort((a, b) => a.sort - b.sort)) {
      if (config.action === 'batchDelete') {
        batchDeleteSort = config.sort;
        continue;
      }
      if (config.action === null && config.key) {
        // 内联自定义按钮：同步内部按钮定义行（custom:view:<viewId>:<key>），授权配置行仍挂 ownerType=view
        const shadowId = await this.ensureInlineCustomButtonDef(viewId, config, buttons);
        desired.set(shadowId, {
          buttonId: shadowId,
          label: config.label || null,
          icon: config.icon || null,
          position: config.position,
          visible: config.visible,
          sort: config.sort,
        });
        continue;
      }
      desired.set(config.buttonId, {
        buttonId: config.buttonId,
        label: config.label || null,
        icon: config.icon || null,
        position: config.position,
        visible: config.visible,
        sort: config.sort,
      });
    }
    if (batchDeleteSort !== null && deleteDef) {
      const deleteButtonId = Number(deleteDef.id);
      if (!desired.has(deleteButtonId)) {
        desired.set(deleteButtonId, {
          buttonId: deleteButtonId,
          label: null,
          icon: null,
          position: 'toolbar',
          visible: true,
          sort: batchDeleteSort,
        });
      }
    }
    const existingByButton = new Map<number, SysMenuButton[]>();
    for (const row of existing) {
      const key = Number(row.buttonId);
      const list = existingByButton.get(key) ?? [];
      list.push(row);
      existingByButton.set(key, list);
    }
    for (const row of existing) {
      const key = Number(row.buttonId);
      const entry = desired.get(key);
      const keep = entry !== undefined && existingByButton.get(key)?.[0] === row;
      if (!keep) {
        await SysRoleButton.remove({ configId: Number(row.id) }, true);
        await SysMenuButton.remove({ id: row.id }, true);
        continue;
      }
      const dirty =
        (row.label ?? null) !== entry.label ||
        (row.icon ?? null) !== entry.icon ||
        (row.position ?? null) !== entry.position ||
        Boolean(row.visible) !== entry.visible ||
        Number(row.sort) !== entry.sort;
      if (dirty) {
        await SysMenuButton.update(
          { id: row.id },
          {
            label: entry.label,
            icon: entry.icon,
            position: entry.position,
            visible: entry.visible,
            sort: entry.sort,
          },
        );
      }
    }
    for (const entry of desired.values()) {
      if (existingByButton.has(entry.buttonId)) {
        continue;
      }
      await SysMenuButton.create({
        ownerType: 'view',
        ownerId: viewId,
        buttonId: entry.buttonId,
        label: entry.label,
        icon: entry.icon,
        position: entry.position,
        visible: entry.visible,
        sort: entry.sort,
      });
    }
  }

  /**
   * 确保内联自定义按钮的内部按钮定义行存在（code `custom:view:<viewId>:<key>`，不出现在旧按钮目录），
   * 并同步名称/图标/位置/排序；返回按钮定义 id（供授权配置行与有效权限码计算复用）。
   */
  private async ensureInlineCustomButtonDef(
    viewId: number,
    config: ViewButtonConfig,
    buttons: SysButton[],
  ): Promise<number> {
    const code = inlineCustomButtonCode(viewId, config.key as string);
    const name = config.label || '自定义按钮';
    const icon = config.icon || '';
    const existing = buttons.find((button) => button.code === code);
    if (!existing) {
      const created = await SysButton.create({
        menuId: null,
        name,
        code,
        isDefault: false,
        icon,
        category: 'view',
        position: config.position,
        visible: true,
        type: 'custom',
        builtin: false,
        script: null,
        sort: config.sort,
      });
      buttons.push(created);
      return Number(created.id);
    }
    const dirty =
      existing.name !== name ||
      (existing.icon ?? '') !== icon ||
      existing.position !== config.position ||
      Number(existing.sort) !== config.sort;
    if (dirty) {
      await SysButton.update({ id: existing.id }, { name, icon, position: config.position, sort: config.sort });
    }
    return Number(existing.id);
  }

  /** 删除视图（软删进入回收站，记录删除人/删除时间） */
  async deleteView(rawId: unknown, deletedBy: number): Promise<void> {
    const view = await this.getActiveView(rawId);
    await this.ViewDef.update({ id: view.id }, { isDeleted: true, deletedBy, deletedAt: new Date() });
  }

  /**
   * 批量删除视图（整批原子软删进入回收站）：先校验全部 id 存在且未软删，
   * 任一不可删则整批失败并返回具体原因（404「视图不存在（ID：x）」），校验通过后再逐个软删并记录删除人/删除时间。
   */
  async batchDeleteViews(input: unknown, deletedBy: number): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const views: ViewDef[] = [];
    for (const id of ids) {
      const view = await this.ViewDef.findOne({ id });
      if (!view || view.isDeleted) {
        throw new ApiError(404, `视图不存在（ID：${id}）`);
      }
      views.push(view);
    }
    const deletedAt = new Date();
    for (const view of views) {
      await this.ViewDef.update({ id: view.id }, { isDeleted: true, deletedBy, deletedAt });
    }
  }

  /**
   * 视图数据查询（排除软删）：
   * - single：按主表单分页查询（默认按主表创建时间倒序；支持 sortField/sortOrder 服务端排序）；
   * - join：主表单 LEFT JOIN 关联表单，被关联字段以 `relation.target` 返回并可筛选；支持按主表字段与 `alias.field` 排序；
   * - api：校验筛选条件为已配置搜索项后交由后端代理请求外部接口，按 JSON Path 映射为 { list, total, page, pageSize }；
   *   排序参数不校验字段存在，原样透传给自定义 API（缺省 createdAt/desc）。
   * pageSize 未传时使用视图配置的分页大小；filters 可为数组或 JSON 字符串（多条件 AND）。
   * 查看者（数据权限）：single / join 透传查看者给记录查询，受限用户仅见主表本人创建的记录（被关联表不按创建人过滤）；
   * api 自定义数据源不适用数据权限（不传/不处理查看者）；未传查看者表示系统内部调用，不做限制。
   */
  async queryViewData(
    rawViewId: unknown,
    query: {
      page?: unknown;
      pageSize?: unknown;
      filters?: unknown;
      sortField?: unknown;
      sortOrder?: unknown;
    } = {},
    viewer?: DataPermissionSubject | null,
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
      return this.queryJoinView(view, query, filters, viewer);
    }
    return this.formRecordService.queryRecords(
      Number(view.formId),
      {
        page: query.page,
        pageSize: query.pageSize,
        defaultPageSize: Number(view.pageSize),
        filters,
        sortField: query.sortField,
        sortOrder: query.sortOrder,
      },
      viewer,
    );
  }

  /**
   * 导出视图当前筛选条件下全部匹配行（跨分页）为 xlsx：
   * - 列为视图可见列（按 order 升序），表头为列标题；
   * - 单元格值按列格式化配置（日期/选项文本/开关/关联标题）输出文本；
   * - 支持 single / join / api 数据源（查询复用 queryViewData）；
   * - 查看者透传给每页查询：受限用户导出范围 = 本人可见记录（api 数据源不受影响）。
   */
  async exportViewXlsx(
    rawViewId: unknown,
    query: { filters?: unknown } = {},
    viewer?: DataPermissionSubject | null,
  ): Promise<ViewExportResult> {
    const view = await this.getActiveView(rawViewId);
    const sourceType = viewSourceTypeOf(view);
    const columns = readJsonArray<ViewColumn>(view.columns)
      .filter((column) => column.visible)
      .sort((a, b) => a.order - b.order);

    const fieldsByName = new Map<string, FormField>();
    const formId = view.formId === null || view.formId === undefined ? null : Number(view.formId);
    if (formId) {
      const meta = await this.loadActiveFormMeta(formId);
      for (const field of meta.fields) {
        fieldsByName.set(field.name, field);
      }
      if (sourceType === 'join') {
        try {
          const resolution = await this.resolveJoinFields(meta, readViewJoins(view), new Map(), false);
          for (const group of resolution.groups) {
            for (const field of group.targetMeta.fields) {
              fieldsByName.set(`${group.prefix}.${field.name}`, field);
            }
          }
        } catch {
          // 关联元数据不可用时按普通文本导出
        }
      }
    }

    const rows: Array<Record<string, unknown>> = [];
    const pageSize = MAX_VIEW_PAGE_SIZE;
    let page = 1;
    for (;;) {
      const result = await this.queryViewData(view.id, { page, pageSize, filters: query.filters }, viewer);
      rows.push(...result.list);
      if (result.list.length < pageSize || rows.length >= result.total || result.list.length === 0) {
        break;
      }
      page += 1;
    }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(sanitizeExportSheetName(view.name));
    if (columns.length > 0) {
      const headerRow = worksheet.addRow(columns.map((column) => column.title));
      headerRow.font = { bold: true };
    }
    for (const record of rows) {
      worksheet.addRow(columns.map((column) => formatViewExportCell(column, fieldsByName.get(column.field), record)));
    }
    const written = await workbook.xlsx.writeBuffer();
    const buffer = Buffer.isBuffer(written) ? written : Buffer.from(written as ArrayBuffer);
    return { filename: `${view.name}.xlsx`, buffer };
  }

  /**
   * 导入 xlsx 批量新增记录（仅单表单数据源视图）：
   * - 解析表头匹配字段并全量校验（必填/类型/选项/业务引用等），存在错误行则整体不写入并返回错误行号与原因；
   * - 全部通过后整批新增（不按主键更新）。
   */
  async importViewRecords(
    rawViewId: unknown,
    file: { filename: string; buffer: Buffer },
    userId: number,
  ): Promise<ViewImportResult> {
    const view = await this.getActiveView(rawViewId);
    if (viewSourceTypeOf(view) !== 'single') {
      throw new ApiError(400, '仅数据源为单表单的视图支持导入');
    }
    if (!file.filename.trim().toLowerCase().endsWith('.xlsx')) {
      throw new ApiError(400, '仅支持导入 .xlsx 文件');
    }
    const formId = view.formId === null || view.formId === undefined ? Number.NaN : Number(view.formId);
    if (!Number.isInteger(formId) || formId <= 0) {
      throw new ApiError(400, '视图未绑定有效表单');
    }
    const meta = await this.loadActiveFormMeta(formId);
    const rows = await parseImportWorkbook(file.buffer, meta.fields);
    const entries: RecordImportEntry[] = rows.map((row) => ({ row: row.row, values: row.values }));
    return this.formRecordService.importRecords(formId, entries, userId);
  }

  /** 自定义 API 数据源查询：校验分页与筛选（白名单）→ 后端代理请求 → 映射为 { list, total, page, pageSize } */
  private async queryApiView(
    view: ViewDef,
    query: { page?: unknown; pageSize?: unknown; sortField?: unknown; sortOrder?: unknown },
    filters: unknown,
  ): Promise<ViewDataPage> {
    const apiConfig = parseApiConfig(readJsonObject(view.apiConfig));
    const page = parsePageParam(query.page, 1, Number.MAX_SAFE_INTEGER);
    const pageSize = parsePageParam(query.pageSize, Number(view.pageSize), MAX_VIEW_PAGE_SIZE);
    const searchItems = readJsonArray<ViewSearchItem>(view.searchItems);
    const search = resolveApiSearchParams(filters, searchItems);
    const sort = parsePassthroughSort({ sortField: query.sortField, sortOrder: query.sortOrder });
    const result = await requestApiDataSource(apiConfig, {
      page,
      pageSize,
      search,
      sort: { field: sort.field, order: sort.order },
    });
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
    query: { page?: unknown; pageSize?: unknown; sortField?: unknown; sortOrder?: unknown },
    filters: unknown,
    viewer?: DataPermissionSubject | null,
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
    // 排序字段若为被关联表 alias.field（未配置为列/搜索项/筛选条件），同样触发对应 LEFT JOIN
    addFieldRef(query.sortField);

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

    return this.formRecordService.queryRecords(
      formId,
      {
        page: query.page,
        pageSize: query.pageSize,
        defaultPageSize: Number(view.pageSize),
        filters,
        joins,
        sortField: query.sortField,
        sortOrder: query.sortOrder,
      },
      viewer,
    );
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

  /** 读取已保存的视图按钮配置（未配置返回 null 表示使用默认按钮）；兼容旧配置结构（仅 buttonId）并规范化 */
  private readViewButtons(view: ViewDef, buttons: SysButton[]): ViewButtonConfig[] | null {
    if (view.buttons === null || view.buttons === undefined) {
      return null;
    }
    return this.normalizeStoredViewButtons(readJsonArray<Record<string, unknown>>(view.buttons as unknown), buttons);
  }

  /** 内置标准按钮定义索引：按动作键（action:<action>）与按定义 id 检索 */
  private indexStandardButtons(buttons: SysButton[]): {
    byAction: Map<ViewStandardAction, SysButton>;
    byId: Map<number, SysButton>;
  } {
    const byAction = new Map<ViewStandardAction, SysButton>();
    const byId = new Map<number, SysButton>();
    for (const button of buttons) {
      byId.set(Number(button.id), button);
      const action = standardButtonAction(button);
      if (
        action !== null &&
        isViewStandardAction(action) &&
        button.code === `action:${action}` &&
        !byAction.has(action)
      ) {
        byAction.set(action, button);
      }
    }
    return { byAction, byId };
  }

  /** 规范化已存储的视图按钮配置（旧配置仅有 buttonId：标准按钮解析出 action 并归一到内置定义，旧自定义按钮 action 为 null） */
  private normalizeStoredViewButtons(raw: Array<Record<string, unknown>>, buttons: SysButton[]): ViewButtonConfig[] {
    const { byAction, byId } = this.indexStandardButtons(buttons);
    const result: ViewButtonConfig[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const rawId = entry.buttonId;
      const rawButtonId =
        typeof rawId === 'number'
          ? rawId
          : typeof rawId === 'string' && /^\d+$/.test(rawId.trim())
            ? Number(rawId.trim())
            : 0;
      const rawKey = typeof entry.key === 'string' ? entry.key.trim() : '';
      // 内联自定义按钮：带按钮键且非标准动作，名称/图标/事件直接随视图保存（无需按钮目录）
      if (rawKey !== '' && !isViewStandardAction(entry.action)) {
        const position: ViewButtonPosition =
          entry.position === 'row' || entry.position === 'toolbar' ? entry.position : 'toolbar';
        const label = typeof entry.label === 'string' ? entry.label : '';
        const icon = typeof entry.icon === 'string' ? entry.icon : '';
        const visible = entry.visible === undefined || entry.visible === null ? true : Boolean(entry.visible);
        const sort =
          typeof entry.sort === 'number' && Number.isFinite(entry.sort) ? entry.sort : (result.length + 1) * 10;
        const events: Record<string, string> = {};
        if (entry.events && typeof entry.events === 'object' && !Array.isArray(entry.events)) {
          const click = (entry.events as Record<string, unknown>).click;
          if (typeof click === 'string' && click.trim() !== '') {
            events.click = click.trim();
          }
        }
        result.push({
          action: null,
          buttonId: 0,
          key: rawKey,
          label,
          icon,
          position,
          visible,
          sort,
          templateUrl: '',
          events,
        });
        continue;
      }
      let action: ViewStandardAction | null = null;
      if (isViewStandardAction(entry.action)) {
        action = entry.action;
      } else if (Number.isSafeInteger(rawButtonId) && rawButtonId > 0) {
        const def = byId.get(rawButtonId);
        const defAction = def ? standardButtonAction(def) : null;
        if (defAction !== null && isViewStandardAction(defAction)) {
          action = defAction;
        }
      }
      const canonicalDef = action ? byAction.get(action) : undefined;
      const buttonId = canonicalDef
        ? Number(canonicalDef.id)
        : Number.isSafeInteger(rawButtonId) && rawButtonId > 0
          ? rawButtonId
          : 0;
      if (buttonId <= 0) {
        continue;
      }
      const def = byId.get(buttonId);
      const position: ViewButtonPosition =
        entry.position === 'row' || entry.position === 'toolbar'
          ? entry.position
          : viewButtonPositionOf(def?.position ?? null, 'toolbar');
      const label = typeof entry.label === 'string' ? entry.label : '';
      const icon = typeof entry.icon === 'string' ? entry.icon : '';
      const visible = entry.visible === undefined || entry.visible === null ? true : Boolean(entry.visible);
      const sort =
        typeof entry.sort === 'number' && Number.isFinite(entry.sort) ? entry.sort : (result.length + 1) * 10;
      const templateUrl = action === 'importTemplate' && typeof entry.templateUrl === 'string' ? entry.templateUrl : '';
      result.push({ action, buttonId, label, icon, position, visible, sort, templateUrl });
    }
    return result;
  }

  /** 视图设计器固定标准按钮选项（8 个固定顺序；新建默认带入前 4 个） */
  async listStandardViewButtons(): Promise<ViewStandardButtonOption[]> {
    const buttons = await SysButton.find();
    const { byAction } = this.indexStandardButtons(buttons);
    const options: ViewStandardButtonOption[] = [];
    const defaultActions = new Set<string>(DEFAULT_VIEW_BUTTON_ACTIONS);
    for (const action of VIEW_STANDARD_ACTIONS) {
      const def = byAction.get(action);
      if (!def) {
        continue;
      }
      options.push({
        buttonId: Number(def.id),
        action,
        name: def.name,
        icon: def.icon ?? '',
        position: viewButtonPositionOf(
          def.position,
          action === 'edit' || action === 'delete' || action === 'view' ? 'row' : 'toolbar',
        ),
        default: defaultActions.has(action),
      });
    }
    return options;
  }

  /** 默认视图按钮配置：按内置标准按钮定义解析 新增/编辑/删除/查看（位置取按钮定义，排序 10、20…） */
  private async loadDefaultViewButtons(): Promise<ViewButtonConfig[]> {
    const buttons = await SysButton.find();
    const { byAction } = this.indexStandardButtons(buttons);
    const defaults: ViewButtonConfig[] = [];
    let sort = 10;
    for (const action of DEFAULT_VIEW_BUTTON_ACTIONS) {
      const button = byAction.get(action);
      if (!button) {
        continue;
      }
      defaults.push({
        action,
        buttonId: Number(button.id),
        label: '',
        icon: '',
        position: viewButtonPositionOf(button.position, 'toolbar'),
        visible: true,
        sort,
        templateUrl: '',
      });
      sort += 10;
    }
    return defaults;
  }

  /**
   * 规范化并校验视图按钮配置（v3 固定标准按钮集合 + 视图内联自定义按钮）：
   * - 标准按钮按动作键 action（固定 8 个）配置，也可兼容旧配置的 buttonId 引用（标准按钮归一到内置定义）；
   * - 旧全局自定义按钮引用自动转换为内联自定义按钮（原 script 包装为 click 事件，保留 api/ctx 注入）；
   * - 内联自定义按钮（action 为 null）：携带视图内唯一按钮键 key（缺省自动生成 custom1、custom2…）、名称（必填）、
   *   图标、位置（toolbar/row）、显隐、排序与事件脚本 events（仅 click，`function onClick($inject){...}` 语法校验）；
   * - 同一标准按钮不重复；本地名称/图标为字符串（≤64）；位置仅支持工具栏/行操作（缺省取按钮定义位置）；显隐为布尔；排序为整数；
   * - 模板地址仅「导入模板」按钮可配置（站内 /files/<uuid> 或 http(s) URL）。
   */
  private async parseViewButtons(raw: unknown): Promise<ViewButtonConfig[] | null> {
    if (raw === undefined || raw === null) {
      return null;
    }
    if (!Array.isArray(raw)) {
      throw new ApiError(400, '视图按钮配置格式错误，应为数组');
    }
    if (raw.length > 50) {
      throw new ApiError(400, '视图按钮配置数量不能超过 50 个');
    }
    const buttons = await SysButton.find();
    const { byAction, byId } = this.indexStandardButtons(buttons);
    const seen = new Set<number>();
    const seenKeys = new Set<string>();
    let autoKeyIndex = 0;
    const nextAutoKey = (): string => {
      let key: string;
      do {
        autoKeyIndex += 1;
        key = `custom${autoKeyIndex}`;
      } while (seenKeys.has(key));
      return key;
    };
    const result: ViewButtonConfig[] = [];
    for (let index = 0; index < raw.length; index += 1) {
      const item = raw[index];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new ApiError(400, `视图按钮配置第 ${index + 1} 项格式错误`);
      }
      const entry = item as Record<string, unknown>;
      const rawId = entry.buttonId;
      const rawButtonId =
        typeof rawId === 'number'
          ? rawId
          : typeof rawId === 'string' && /^\d+$/.test(rawId.trim())
            ? Number(rawId.trim())
            : NaN;
      const hasActionKey = entry.action !== undefined && entry.action !== null && entry.action !== '';
      const rawKey = typeof entry.key === 'string' ? entry.key.trim() : '';
      const referencesCatalogButton = Number.isSafeInteger(rawButtonId) && rawButtonId > 0;
      // 内联自定义按钮：未引用旧按钮目录定义，且显式声明自定义（action 为 null / 提供按钮键 / 携带事件或名称）
      const isInlineCustom =
        !hasActionKey &&
        !referencesCatalogButton &&
        (rawKey !== '' || entry.action === null || entry.events !== undefined || entry.label !== undefined);
      if (isInlineCustom) {
        result.push(this.parseInlineCustomViewButton(entry, index, seenKeys, nextAutoKey));
        continue;
      }
      let action: ViewStandardAction | null = null;
      let def: SysButton | undefined;
      if (hasActionKey) {
        if (!isViewStandardAction(entry.action)) {
          throw new ApiError(400, `视图按钮配置不支持的动作「${String(entry.action)}」`);
        }
        action = entry.action;
        def = byAction.get(action);
        if (!def) {
          throw new ApiError(400, `视图按钮配置缺少内置标准按钮定义（${action}）`);
        }
      } else {
        if (!referencesCatalogButton) {
          throw new ApiError(400, '视图按钮配置缺少有效的按钮 ID');
        }
        def = byId.get(rawButtonId);
        if (!def) {
          throw new ApiError(400, `视图按钮配置引用了不存在的按钮（ID：${rawButtonId}）`);
        }
        const defAction = standardButtonAction(def);
        if (defAction !== null) {
          if (!isViewStandardAction(defAction)) {
            throw new ApiError(400, `视图按钮配置不支持按钮「${def.name}」`);
          }
          action = defAction;
          def = byAction.get(action) ?? def;
        }
      }
      const buttonId = Number(def.id);
      if (seen.has(buttonId)) {
        throw new ApiError(400, `视图按钮配置「${def.name}」重复`);
      }
      seen.add(buttonId);
      const label = this.parseViewButtonText(entry.label, def.name, '按钮名称');
      const icon = this.parseViewButtonText(entry.icon, def.name, '按钮图标');
      let position: ViewButtonPosition;
      if (entry.position === undefined || entry.position === null || entry.position === '') {
        position = viewButtonPositionOf(def.position, 'toolbar');
      } else if (
        typeof entry.position === 'string' &&
        (VIEW_BUTTON_POSITIONS as readonly string[]).includes(entry.position)
      ) {
        position = entry.position as ViewButtonPosition;
      } else {
        throw new ApiError(400, `视图按钮配置「${def.name}」的位置不支持`);
      }
      let visible = true;
      if (entry.visible !== undefined && entry.visible !== null) {
        if (typeof entry.visible !== 'boolean') {
          throw new ApiError(400, `视图按钮配置「${def.name}」的显隐必须为布尔值`);
        }
        visible = entry.visible;
      }
      let sort: number;
      if (entry.sort === undefined || entry.sort === null) {
        sort = (index + 1) * 10;
      } else if (typeof entry.sort === 'number' && Number.isInteger(entry.sort)) {
        sort = entry.sort;
      } else {
        throw new ApiError(400, `视图按钮配置「${def.name}」的排序必须为整数`);
      }
      let templateUrl = '';
      if (action === 'importTemplate') {
        templateUrl = parseViewButtonTemplateUrl(entry.templateUrl, def.name);
      } else if (entry.templateUrl !== undefined && entry.templateUrl !== null) {
        if (typeof entry.templateUrl !== 'string') {
          throw new ApiError(400, `视图按钮配置「${def.name}」的模板地址必须为字符串`);
        }
        if (entry.templateUrl.trim() !== '') {
          throw new ApiError(
            400,
            `视图按钮配置「${def.name}」不支持配置模板地址（仅「导入模板」按钮支持配置模板地址）`,
          );
        }
      }
      result.push({ action, buttonId, label, icon, position, visible, sort, templateUrl });
    }
    return result;
  }

  /** 解析内联自定义按钮配置（名称必填、按钮键唯一、位置 toolbar/row、仅 click 事件且做语法校验） */
  private parseInlineCustomViewButton(
    entry: Record<string, unknown>,
    index: number,
    seenKeys: Set<string>,
    nextAutoKey: () => string,
  ): ViewButtonConfig {
    let key: string;
    if (entry.key !== undefined && entry.key !== null && entry.key !== '') {
      if (typeof entry.key !== 'string') {
        throw new ApiError(400, '视图自定义按钮的按钮键必须为字符串');
      }
      key = entry.key.trim();
      if (!VIEW_CUSTOM_BUTTON_KEY_PATTERN.test(key)) {
        throw new ApiError(400, `视图自定义按钮的按钮键「${key}」不合法`);
      }
    } else {
      key = nextAutoKey();
    }
    if (seenKeys.has(key)) {
      throw new ApiError(400, `视图自定义按钮的按钮键「${key}」重复`);
    }
    if (entry.label !== undefined && entry.label !== null && typeof entry.label !== 'string') {
      throw new ApiError(400, '视图自定义按钮的名称必须为字符串');
    }
    const label = typeof entry.label === 'string' ? entry.label.trim() : '';
    if (!label) {
      throw new ApiError(400, `视图自定义按钮「${key}」名称不能为空`);
    }
    if (label.length > 64) {
      throw new ApiError(400, `视图自定义按钮「${key}」名称不能超过 64 个字符`);
    }
    const icon = this.parseViewButtonText(entry.icon, label, '按钮图标');
    let position: ViewButtonPosition = 'toolbar';
    if (entry.position !== undefined && entry.position !== null && entry.position !== '') {
      if (
        typeof entry.position !== 'string' ||
        !(VIEW_BUTTON_POSITIONS as readonly string[]).includes(entry.position)
      ) {
        throw new ApiError(400, `视图按钮配置「${label}」的位置不支持`);
      }
      position = entry.position as ViewButtonPosition;
    }
    let visible = true;
    if (entry.visible !== undefined && entry.visible !== null) {
      if (typeof entry.visible !== 'boolean') {
        throw new ApiError(400, `视图按钮配置「${label}」的显隐必须为布尔值`);
      }
      visible = entry.visible;
    }
    let sort: number;
    if (entry.sort === undefined || entry.sort === null) {
      sort = (index + 1) * 10;
    } else if (typeof entry.sort === 'number' && Number.isInteger(entry.sort)) {
      sort = entry.sort;
    } else {
      throw new ApiError(400, `视图按钮配置「${label}」的排序必须为整数`);
    }
    if (entry.templateUrl !== undefined && entry.templateUrl !== null) {
      if (typeof entry.templateUrl !== 'string') {
        throw new ApiError(400, `视图按钮配置「${label}」的模板地址必须为字符串`);
      }
      if (entry.templateUrl.trim() !== '') {
        throw new ApiError(400, `视图按钮配置「${label}」不支持配置模板地址（仅「导入模板」按钮支持配置模板地址）`);
      }
    }
    const events = parseButtonEvents(entry.events, `视图按钮配置「${label}」`);
    seenKeys.add(key);
    return { action: null, buttonId: 0, key, label, icon, position, visible, sort, templateUrl: '', events };
  }

  private parseViewButtonText(value: unknown, buttonName: string, fieldLabel: string): string {
    if (value === undefined || value === null) {
      return '';
    }
    if (typeof value !== 'string') {
      throw new ApiError(400, `视图按钮配置「${buttonName}」的${fieldLabel}必须为字符串`);
    }
    const trimmed = value.trim();
    if (trimmed.length > 64) {
      throw new ApiError(400, `视图按钮配置「${buttonName}」的${fieldLabel}不能超过 64 个字符`);
    }
    return trimmed;
  }

  /**
   * 视图运行时按钮（统一按钮列表，调用方按当前用户按钮权限码过滤）：
   * 1. 视图按钮配置（视图设计器保存的配置；未配置时为默认按钮 新增/编辑/删除/查看）；
   * 2. 兼容视图级按钮配置行（sys_menu_button ownerType=view，去重）；
   * 3. 当前视图菜单的按钮配置（sys_menu_button ownerType=menu，去重追加：旧视图自定义按钮配置兼容）；
   * 同一按钮定义只出现一次（视图配置优先）；标准按钮有效权限码为 menu:<menuId>:<动作键>，自定义按钮为定义 code。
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
    const view = await this.ViewDef.findOne({ id: viewId });
    const buttons = await SysButton.find();
    const storedButtons = view && !view.isDeleted ? this.readViewButtons(view, buttons) : null;
    const isApiView = Boolean(view && viewSourceTypeOf(view) === 'api');
    const viewButtons = storedButtons ?? (isApiView ? [] : await this.loadDefaultViewButtons());
    const allConfigs = await SysMenuButton.find();
    const viewConfigRows = allConfigs
      .filter((config) => config.ownerType === 'view' && Number(config.ownerId) === viewId)
      .sort((a, b) => Number(a.sort) - Number(b.sort) || Number(a.id) - Number(b.id));
    const menuConfigRows =
      menuId === null
        ? []
        : allConfigs
            .filter((config) => config.ownerType === 'menu' && Number(config.ownerId) === menuId)
            .sort((a, b) => Number(a.sort) - Number(b.sort) || Number(a.id) - Number(b.id));
    const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
    const buttonByCode = new Map(buttons.map((button) => [button.code, button]));
    const items: ViewRuntimeButton[] = [];
    const seenButtonIds = new Set<number>();
    const seenCustomKeys = new Set<string>();

    const push = (config: {
      configId: number;
      buttonId: number;
      label: string | null;
      icon: string | null;
      position: ButtonPosition | null;
      visible: boolean;
      sort: number;
      source: 'view' | 'menu';
      templateUrl?: string | null;
    }): void => {
      const def = buttonById.get(config.buttonId);
      // 内联自定义按钮的内部定义行只用于授权，运行时按钮由视图内联配置直接生成
      if (
        !def ||
        isInlineCustomButtonCode(def.code) ||
        config.visible === false ||
        seenButtonIds.has(config.buttonId)
      ) {
        return;
      }
      seenButtonIds.add(config.buttonId);
      const action = standardButtonAction(def);
      const fallbackPosition = RUNTIME_BUTTON_POSITIONS.includes(def.position as ButtonPosition)
        ? (def.position as ButtonPosition)
        : 'toolbar';
      const position = RUNTIME_BUTTON_POSITIONS.includes(config.position as ButtonPosition)
        ? (config.position as ButtonPosition)
        : fallbackPosition;
      const code = effectiveButtonCode(def, menuId);
      // 图标：视图侧按钮（视图设计器配置与视图级配置行 ownerType=view）空图标即真无图标，不回退按钮目录默认图标（#81）；
      // 菜单侧配置行（ownerType=menu）沿用「未配置取目录值」口径，不在本票范围。
      const icon = config.source === 'view' ? (config.icon ?? '') : config.icon || def.icon || '';
      items.push({
        configId: config.configId,
        buttonId: config.buttonId,
        key: null,
        label: config.label || def.name,
        icon,
        code,
        type: def.type === 'standard' ? 'standard' : 'custom',
        action,
        script: def.script ?? null,
        events: null,
        position,
        sort: config.sort,
        source: config.source,
        templateUrl: action === 'importTemplate' ? config.templateUrl || null : null,
      });
    };

    viewButtons
      .map((config, index) => ({ config, index }))
      .sort((a, b) => a.config.sort - b.config.sort || a.index - b.index)
      .forEach(({ config }) => {
        // 内联自定义按钮：名称/图标/位置/事件随视图保存，权限码 menu:<menuId>:custom:<key>
        if (config.action === null && config.key) {
          const key = config.key;
          if (!config.visible || seenCustomKeys.has(key)) {
            return;
          }
          seenCustomKeys.add(key);
          const shadow = buttonByCode.get(inlineCustomButtonCode(viewId, key));
          const shadowId = shadow ? Number(shadow.id) : 0;
          items.push({
            configId: shadowId,
            buttonId: shadowId,
            key,
            label: config.label,
            icon: config.icon,
            code: customButtonCode(menuId, key),
            type: 'custom',
            action: null,
            script: null,
            events: config.events && Object.keys(config.events).length > 0 ? { ...config.events } : {},
            position: config.position as ButtonPosition,
            sort: config.sort,
            source: 'view',
            templateUrl: null,
          });
          return;
        }
        push({
          configId: config.buttonId,
          buttonId: config.buttonId,
          label: config.label || null,
          icon: config.icon || null,
          position: config.position as ButtonPosition,
          visible: config.visible,
          sort: config.sort,
          source: 'view',
          templateUrl: config.templateUrl || null,
        });
      });
    // 视图按钮配置行（ownerType=view）与旧菜单按钮配置行（ownerType=menu）合并：source 与配置归属一致
    const mergedConfigRows = [
      ...viewConfigRows.map((row) => ({ row, source: 'view' as const })),
      ...menuConfigRows.map((row) => ({ row, source: 'menu' as const })),
    ].sort((a, b) => Number(a.row.sort) - Number(b.row.sort) || Number(a.row.id) - Number(b.row.id));
    for (const { row: config, source } of mergedConfigRows) {
      push({
        configId: Number(config.id),
        buttonId: Number(config.buttonId),
        label: config.label ?? null,
        icon: config.icon ?? null,
        position: (config.position as ButtonPosition | null) ?? null,
        visible: Boolean(config.visible),
        sort: Number(config.sort),
        source,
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
        if (
          derivedByRelation.get(relationName)?.has(targetName) ||
          systemByRelation.get(relationName)?.has(targetName)
        ) {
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
    const storedButtons = this.readViewButtons(view, await SysButton.find());
    const buttons = storedButtons ?? (sourceType === 'api' ? [] : await this.loadDefaultViewButtons());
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
      buttons,
      joinedFields,
      pageSize: Number(view.pageSize),
      createdAt: formatDateTime(view.createdAt),
      updatedAt: formatDateTime(view.updatedAt),
    };
  }
}

const MAX_VIEW_PAGE_SIZE = 100;

export interface ViewExportResult {
  filename: string;
  buffer: Buffer;
}

function sanitizeExportSheetName(name: string): string {
  const cleaned = name
    .replace(/[\\/*?:[\]]/g, ' ')
    .trim()
    .slice(0, 31);
  return cleaned || '数据';
}

function formatExportDateWithPattern(raw: unknown, pattern: string): string {
  const text = String(raw);
  const matched = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?/.exec(text);
  if (!matched) {
    return text;
  }
  const [, year, month, day, hour = '00', minute = '00', second = '00'] = matched;
  return pattern
    .replace(/YYYY/g, year)
    .replace(/MM/g, month)
    .replace(/DD/g, day)
    .replace(/HH/g, hour)
    .replace(/mm/g, minute)
    .replace(/ss/g, second);
}

function formatExportOptionLabel(field: FormField | undefined, value: unknown): string {
  const text = String(value);
  const option = (field?.options ?? []).find((item) => item.value === text);
  return option ? option.label : text;
}

function formatExportSwitchCell(raw: unknown): string {
  if (raw === true || raw === 1 || raw === '1' || raw === 'true') {
    return '是';
  }
  if (raw === false || raw === 0 || raw === '0' || raw === 'false') {
    return '否';
  }
  return String(raw);
}

function formatExportPlainCell(raw: unknown): string {
  if (raw === null || raw === undefined) {
    return '';
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item)).join('、');
  }
  if (typeof raw === 'boolean') {
    return raw ? '是' : '否';
  }
  return String(raw);
}

function formatViewExportCell(
  column: ViewColumn,
  field: FormField | undefined,
  record: Record<string, unknown>,
): string {
  const raw = record[column.field];
  if (raw === null || raw === undefined) {
    return '';
  }
  switch (column.format) {
    case 'date': {
      const pattern =
        column.dateFormat && column.dateFormat.trim()
          ? column.dateFormat.trim()
          : field?.type === 'datetime'
            ? 'YYYY-MM-DD HH:mm:ss'
            : 'YYYY-MM-DD';
      return formatExportDateWithPattern(raw, pattern);
    }
    case 'option':
      return Array.isArray(raw)
        ? raw.map((item) => formatExportOptionLabel(field, item)).join('、')
        : formatExportOptionLabel(field, raw);
    case 'switch':
      return formatExportSwitchCell(raw);
    case 'relation': {
      const title = record[`${column.field}Title`];
      if (typeof title === 'string' && title !== '') {
        return title;
      }
      return `记录不存在或已删除 #${String(raw)}`;
    }
    default:
      return formatExportPlainCell(raw);
  }
}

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
