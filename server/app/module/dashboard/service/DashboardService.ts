import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { rawQuery, type RawQueryResult } from '../../../lib/raw_query.ts';
import { parseTableSort, sortTableItems, type TableSortInput } from '../../../lib/table_sort.ts';
import { requireObject } from '../../../lib/validation.ts';
import { normalizeRecordFilters } from '../../form/lib/record-query.ts';
import type { FormField } from '../../form/lib/schema.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { FormService } from '../../form/service/FormService.ts';
import {
  DASHBOARD_MAX_CHARTS,
  buildAggregateQuery,
  buildCustomCountQuery,
  buildCustomRowsQuery,
  formatDimensionLabel,
  normalizeAggregateValue,
  parseChartConfigByType,
  parseChartFormId,
  parseChartId,
  parseChartLayout,
  parseChartTitle,
  parseChartType,
  parseDashboardName,
  type DashboardCardConfig,
  type DashboardChart,
  type DashboardChartMetric,
  type DashboardChartType,
  type DashboardCustomConfig,
} from '../lib/dashboard-schema.ts';
import { CUSTOM_SOURCE_LIMIT_DEFAULT, evaluateCustomOption, normalizeCustomRow } from '../lib/custom-chart.ts';
import { DashboardDef } from '../model/DashboardDef.ts';

export interface DashboardItem {
  id: number;
  name: string;
  charts: DashboardChart[];
  createdAt: string | null;
  updatedAt: string | null;
}

/** 分组行：label 为规范化维度标签，value 为指标值；散点图额外带 x（第二指标 X 值） */
export interface DashboardChartRow {
  label: string;
  value: number | null;
  x?: number | null;
}

/** 数据卡片单个指标的计算结果（无维度时 value 为单值、rows 为空；有维度时 value 为 null、rows 为分组行） */
export interface DashboardCardMetricData {
  label: string;
  value: number | null;
  rows: DashboardChartRow[];
}

/** 自定义图表原始行：`{ 字段: 值 }`（仅含数据源字段白名单列） */
export type DashboardRawRow = Record<string, unknown>;

/**
 * 单个图表的聚合结果：无维度（指标卡/仪表盘）时 value 为单值、rows 为空；有维度时 value 为 null、rows 为分组行；
 * 数据卡片额外带 card.metrics（最多 4 个指标的独立结果）；静态图表（mermaid 及未绑定数据源/变量的 custom）返回空结果；
 * 自定义图表绑定数据源或定义变量时：rows 为原始行数组、count 为筛选匹配总数、option 为服务端求值后的 ECharts option。
 */
export interface DashboardChartData {
  chartId: string;
  type: DashboardChartType;
  value: number | null;
  rows: DashboardChartRow[] | DashboardRawRow[];
  count?: number;
  option?: Record<string, unknown>;
  card?: { metrics: DashboardCardMetricData[] };
}

export interface DashboardDataResult {
  charts: DashboardChartData[];
}

/** 看板设计器候选项：未删除表单及其字段元数据（配置图表数据源用） */
export interface DashboardFormOption {
  id: number;
  name: string;
  fields: FormField[];
}

/** 看板下拉候选项（菜单管理选择目标看板用） */
export interface DashboardOption {
  id: number;
  name: string;
}

interface FormMeta {
  tableName: string;
  fields: FormField[];
}

function parseDashboardId(rawId: unknown): number {
  const id = typeof rawId === 'number' ? rawId : Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ApiError(404, '看板不存在');
  }
  return id;
}

/**
 * 看板定义服务：看板 CRUD、图表配置校验与聚合数据查询。
 * 图表配置按数据源表单字段元数据做字段白名单校验（维度/指标/筛选），
 * 聚合查询生成参数化 SQL（见 buildAggregateQuery），软删记录与软删看板均排除。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class DashboardService {
  @Inject()
  private readonly DashboardDef: typeof DashboardDef;

  @Inject()
  private readonly FormDef: typeof FormDef;

  @Inject()
  private readonly formService: FormService;

  /**
   * 看板设计列表（统一分页形状，排除已软删，默认 createdAt 倒序最新在前）：
   * `keyword` 按看板名称模糊搜索（忽略大小写与首尾空白）；支持白名单列排序，排序后再分页；
   * 未传分页参数按默认分页返回。
   */
  async listDashboards(query: ListQuery, sortInput: TableSortInput = {}): Promise<ListPage<DashboardItem>> {
    const sort = parseTableSort(sortInput, {
      fields: {
        id: '`dashboard_def`.`id`',
        name: '`dashboard_def`.`name`',
        createdAt: '`dashboard_def`.`created_at`',
        updatedAt: '`dashboard_def`.`updated_at`',
      },
      tiebreakers: ['`dashboard_def`.`id`'],
    });
    const keyword = query.keyword.toLowerCase();
    const dashboards = await this.DashboardDef.find().order('id', 'asc');
    const filtered = dashboards
      .filter((dashboard) => !dashboard.isDeleted)
      .filter((dashboard) => !keyword || dashboard.name.toLowerCase().includes(keyword))
      .map((dashboard) => this.toDashboardItem(dashboard));
    const sorted = sortTableItems(filtered, sort, {
      id: (dashboard) => dashboard.id,
      name: (dashboard) => dashboard.name,
      createdAt: (dashboard) => dashboard.createdAt,
      updatedAt: (dashboard) => dashboard.updatedAt,
    });
    return paginate(sorted, query);
  }

  /** 看板定义详情（已软删视为不存在） */
  async getDashboard(rawId: unknown): Promise<DashboardItem> {
    const dashboard = await this.getActiveDashboard(rawId);
    return this.toDashboardItem(dashboard);
  }

  /** 取未软删的看板定义模型（数据查询/菜单目标校验复用） */
  async getActiveDashboard(rawId: unknown): Promise<DashboardDef> {
    const id = parseDashboardId(rawId);
    const dashboard = await this.DashboardDef.findOne({ id });
    if (!dashboard || dashboard.isDeleted) {
      throw new ApiError(404, '看板不存在');
    }
    return dashboard;
  }

  /** 新建看板：按表单元数据校验并规范化全部图表配置 → 落库 */
  async createDashboard(input: unknown): Promise<DashboardItem> {
    const payload = requireObject(input);
    const name = parseDashboardName(payload.name);
    const charts = await this.parseCharts(payload.charts);
    const created = await this.DashboardDef.create({ name, charts, isDeleted: false });
    return this.getDashboard(Number(created.id));
  }

  /** 编辑看板：名称与/或图表配置（整组替换并重新校验）；非法配置被拒且原配置保持不变 */
  async updateDashboard(rawId: unknown, input: unknown): Promise<DashboardItem> {
    const payload = requireObject(input);
    const dashboard = await this.getActiveDashboard(rawId);
    const changes: Partial<{ name: string; charts: DashboardChart[] }> = {};
    if ('name' in payload) {
      changes.name = parseDashboardName(payload.name);
    }
    if ('charts' in payload) {
      changes.charts = await this.parseCharts(payload.charts);
    }
    if (Object.keys(changes).length > 0) {
      await this.DashboardDef.update({ id: dashboard.id }, changes);
    }
    return this.getDashboard(Number(dashboard.id));
  }

  /** 删除看板（软删进入回收站，记录删除人/删除时间） */
  async deleteDashboard(rawId: unknown, deletedBy: number): Promise<void> {
    const dashboard = await this.getActiveDashboard(rawId);
    await this.DashboardDef.update({ id: dashboard.id }, { isDeleted: true, deletedBy, deletedAt: new Date() });
  }

  /**
   * 批量删除看板（整批原子软删进入回收站）：先校验全部 id 存在且未软删，
   * 任一不可删则整批失败并返回具体原因（404「看板不存在（ID：x）」），校验通过后再逐个软删并记录删除人/删除时间。
   */
  async batchDeleteDashboards(input: unknown, deletedBy: number): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const dashboards: DashboardDef[] = [];
    for (const id of ids) {
      const dashboard = await this.DashboardDef.findOne({ id });
      if (!dashboard || dashboard.isDeleted) {
        throw new ApiError(404, `看板不存在（ID：${id}）`);
      }
      dashboards.push(dashboard);
    }
    const deletedAt = new Date();
    for (const dashboard of dashboards) {
      await this.DashboardDef.update({ id: dashboard.id }, { isDeleted: true, deletedBy, deletedAt });
    }
  }

  /** 看板设计器候选项：未删除表单及其字段元数据 */
  async listFormOptions(): Promise<DashboardFormOption[]> {
    const forms = await this.formService.listAllForms();
    return forms.map((form) => ({ id: form.id, name: form.name, fields: form.fields }));
  }

  /** 看板下拉候选项（菜单管理选择目标看板）：未删除看板按 id 升序 */
  async listDashboardOptions(): Promise<DashboardOption[]> {
    const dashboards = await this.DashboardDef.find().order('id', 'asc');
    return dashboards
      .filter((dashboard) => !dashboard.isDeleted)
      .map((dashboard) => ({ id: Number(dashboard.id), name: dashboard.name }));
  }

  /**
   * 设计器预览：接收单个图表的数据源配置（与保存时相同的白名单校验与聚合规则），不落库。
   * 返回 { chartId: 'preview', type, value, rows }。
   */
  async previewChart(input: unknown): Promise<DashboardChartData> {
    const payload = requireObject(input);
    const metaCache = new Map<number, FormMeta | null>();
    const charts = await this.parseCharts([payload], metaCache);
    const chart = charts[0];
    return this.queryChartData({ ...chart, id: 'preview' }, metaCache);
  }

  /** 看板聚合数据：按图表顺序返回每个图表的数据（每个图表独立按表单元数据校验并聚合） */
  async queryDashboardData(rawId: unknown): Promise<DashboardDataResult> {
    const dashboard = await this.getActiveDashboard(rawId);
    const charts = readJsonArray<DashboardChart>(dashboard.charts);
    const metaCache = new Map<number, FormMeta | null>();
    const results: DashboardChartData[] = [];
    for (const chart of charts) {
      results.push(await this.queryChartData(chart, metaCache));
    }
    return { charts: results };
  }

  /** 校验并规范化图表数组（保存/更新/预览共用） */
  private async parseCharts(
    input: unknown,
    metaCache: Map<number, FormMeta | null> = new Map(),
  ): Promise<DashboardChart[]> {
    if (input === undefined || input === null) {
      return [];
    }
    if (!Array.isArray(input)) {
      throw new ApiError(400, '图表配置格式错误');
    }
    if (input.length > DASHBOARD_MAX_CHARTS) {
      throw new ApiError(400, `图表数量不能超过 ${DASHBOARD_MAX_CHARTS} 个`);
    }
    const usedIds = new Set<string>();
    const charts: DashboardChart[] = [];
    for (let index = 0; index < input.length; index += 1) {
      const raw = input[index];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new ApiError(400, '图表配置格式错误');
      }
      const item = raw as Record<string, unknown>;
      const id = parseChartId(item.id, index, usedIds);
      const type = parseChartType(item.type);
      const title = parseChartTitle(item.title);
      const layout = parseChartLayout(item.layout, index);
      const isMermaid = type === 'mermaid';
      let formId: number | null = null;
      let fields: FormField[] | null = null;
      if (type === 'custom') {
        // 自定义图表（#65）：可选绑定单个数据源表单；其余静态图表不接受 formId
        if (item.formId !== undefined && item.formId !== null && item.formId !== '') {
          formId = parseChartFormId(item.formId);
          const meta = await this.loadActiveFormMeta(formId, metaCache);
          if (!meta) {
            throw new ApiError(400, '图表数据源表单不存在');
          }
          fields = meta.fields;
        }
      } else if (!isMermaid) {
        formId = parseChartFormId(item.formId);
        const meta = await this.loadActiveFormMeta(formId, metaCache);
        if (!meta) {
          throw new ApiError(400, '图表数据源表单不存在');
        }
        fields = meta.fields;
      }
      const config = parseChartConfigByType(item, type, fields);
      charts.push({ id, type, title, layout, formId, ...config });
    }
    return charts;
  }

  /** 计算单个图表数据：按最新表单元数据重新校验配置 → 生成参数化聚合 SQL → 规范化结果 */
  private async queryChartData(
    chart: DashboardChart,
    metaCache: Map<number, FormMeta | null>,
  ): Promise<DashboardChartData> {
    const type = parseChartType(chart.type);
    const raw = chart as unknown as Record<string, unknown>;
    if (type === 'mermaid') {
      // 静态图表：重新校验源码配置后返回空结果（不依赖表单聚合）
      parseChartConfigByType(raw, type, null);
      return { chartId: chart.id, type, value: null, rows: [] };
    }
    if (type === 'custom') {
      return this.queryCustomChartData(chart, metaCache);
    }
    const meta = await this.loadActiveFormMeta(Number(chart.formId), metaCache);
    if (!meta) {
      throw new ApiError(400, '图表数据源表单不存在');
    }
    const config = parseChartConfigByType(raw, type, meta.fields);
    const visibleFields = meta.fields.filter((field) => !field.hidden);
    const fieldsByName = new Map(visibleFields.map((field) => [field.name, field]));
    const dimensionField = config.dimension ? (fieldsByName.get(config.dimension) ?? null) : null;
    const normalizeFilters = (filters: DashboardChart['filters']) => normalizeRecordFilters(filters, visibleFields);
    const queryRows = async (
      metric: DashboardChartMetric,
      dimField: FormField | null,
      filters: DashboardChart['filters'],
    ) => {
      const query = buildAggregateQuery(meta.tableName, dimField, metric, normalizeFilters(filters));
      const result = await this.query(query.sql, query.params);
      return Array.isArray(result.rows) ? result.rows : [];
    };
    const groupedRows = (dimField: FormField, rows: Array<Record<string, unknown>>): DashboardChartRow[] =>
      rows.map((row) => ({
        label: formatDimensionLabel(dimField, row.dimension),
        value: normalizeAggregateValue(row.value),
      }));

    if (type === 'card') {
      const cardConfig = config.card as DashboardCardConfig;
      const metrics: DashboardCardMetricData[] = [];
      for (const entry of cardConfig.metrics) {
        const dimField = entry.dimension ? (fieldsByName.get(entry.dimension) ?? null) : null;
        const rows = await queryRows(entry, dimField, entry.filters);
        if (!dimField) {
          metrics.push({ label: entry.label, value: normalizeAggregateValue(rows[0]?.value), rows: [] });
        } else {
          metrics.push({ label: entry.label, value: null, rows: groupedRows(dimField, rows) });
        }
      }
      return { chartId: chart.id, type, value: null, rows: [], card: { metrics } };
    }

    if (type === 'gauge') {
      const rows = await queryRows(config.metric as DashboardChartMetric, null, config.filters);
      return { chartId: chart.id, type, value: normalizeAggregateValue(rows[0]?.value), rows: [] };
    }

    if (!dimensionField) {
      const rows = await queryRows(config.metric as DashboardChartMetric, null, config.filters);
      return { chartId: chart.id, type, value: normalizeAggregateValue(rows[0]?.value), rows: [] };
    }

    if (type === 'scatter') {
      // 散点图：同一维度/筛选下分别聚合 Y（metric）与 X（xMetric），按维度原始值合并为点
      const yRows = await queryRows(config.metric as DashboardChartMetric, dimensionField, config.filters);
      const xRows = await queryRows(config.xMetric as DashboardChartMetric, dimensionField, config.filters);
      const xByDimension = new Map<string, unknown>();
      for (const row of xRows) {
        xByDimension.set(String(row.dimension), row.value);
      }
      return {
        chartId: chart.id,
        type,
        value: null,
        rows: yRows.map((row) => ({
          label: formatDimensionLabel(dimensionField, row.dimension),
          value: normalizeAggregateValue(row.value),
          x: normalizeAggregateValue(xByDimension.get(String(row.dimension))),
        })),
      };
    }

    const rows = await queryRows(config.metric as DashboardChartMetric, dimensionField, config.filters);
    return { chartId: chart.id, type, value: null, rows: groupedRows(dimensionField, rows) };
  }

  /**
   * 自定义图表数据（#65）：按最新表单元数据重新校验数据源配置（字段白名单/筛选/排序/条数上限与变量），
   * 有数据源时查询筛选匹配总数（count）与原始行（rows，字段白名单列，按配置排序并截断到 limit）；
   * 变量与占位符在服务端求值（白名单函数，不执行任意 JS）得到最终 option。
   * 未绑定数据源且未定义变量时保持旧行为：返回空 rows 与 value null（不回传 option）。
   */
  private async queryCustomChartData(
    chart: DashboardChart,
    metaCache: Map<number, FormMeta | null>,
  ): Promise<DashboardChartData> {
    const raw = chart as unknown as Record<string, unknown>;
    const hasFormId = chart.formId !== null && chart.formId !== undefined;
    const meta = hasFormId ? await this.loadActiveFormMeta(Number(chart.formId), metaCache) : null;
    if (hasFormId && !meta) {
      throw new ApiError(400, '图表数据源表单不存在');
    }
    const config = parseChartConfigByType(raw, 'custom', meta?.fields ?? null);
    const customConfig = config.custom as DashboardCustomConfig;
    const hasSource = Boolean(meta && customConfig.fields);
    const hasVariables = Boolean(customConfig.variables && Object.keys(customConfig.variables).length > 0);
    if (!hasSource) {
      if (!hasVariables) {
        return { chartId: chart.id, type: 'custom', value: null, rows: [] };
      }
      const option = evaluateCustomOption(customConfig, [], 0);
      return { chartId: chart.id, type: 'custom', value: null, rows: [], count: 0, option };
    }
    const formMeta = meta as FormMeta;
    const visibleFields = formMeta.fields.filter((field) => !field.hidden);
    const fieldsByName = new Map(visibleFields.map((field) => [field.name, field]));
    const selectedFields = (customConfig.fields as string[])
      .map((name) => fieldsByName.get(name))
      .filter((field): field is FormField => Boolean(field));
    const filters = normalizeRecordFilters(config.filters, visibleFields);
    const countQuery = buildCustomCountQuery(formMeta.tableName, filters);
    const countResult = await this.query(countQuery.sql, countQuery.params);
    const countRows = Array.isArray(countResult.rows) ? countResult.rows : [];
    const count = normalizeAggregateValue(countRows[0]?.total) ?? 0;
    const rowsQuery = buildCustomRowsQuery(
      formMeta.tableName,
      selectedFields,
      filters,
      customConfig.sort,
      customConfig.limit ?? CUSTOM_SOURCE_LIMIT_DEFAULT,
    );
    const rowsResult = await this.query(rowsQuery.sql, rowsQuery.params);
    const rawRows = Array.isArray(rowsResult.rows) ? rowsResult.rows : [];
    const rows = rawRows.map((row) => normalizeCustomRow(selectedFields, row));
    const option = evaluateCustomOption(customConfig, rows, count);
    return { chartId: chart.id, type: 'custom', value: null, rows, count, option };
  }

  /** 读取未删除表单元数据（带缓存；不存在/已删除返回 null）；保存与查询时都重新读取最新元数据 */
  private async loadActiveFormMeta(formId: number, cache: Map<number, FormMeta | null>): Promise<FormMeta | null> {
    if (cache.has(formId)) {
      return cache.get(formId) ?? null;
    }
    const form = await this.FormDef.findOne({ id: formId });
    const meta = form && !form.isDeleted ? this.formService.toFormItem(form) : null;
    const entry = meta ? { tableName: meta.tableName, fields: meta.fields } : null;
    cache.set(formId, entry);
    return entry;
  }

  private toDashboardItem(dashboard: DashboardDef): DashboardItem {
    return {
      id: Number(dashboard.id),
      name: dashboard.name,
      charts: readJsonArray<DashboardChart>(dashboard.charts),
      createdAt: formatDateTime(dashboard.createdAt),
      updatedAt: formatDateTime(dashboard.updatedAt),
    };
  }

  private async query(sql: string, params: unknown[] = []): Promise<RawQueryResult> {
    return rawQuery(this.DashboardDef, sql, params);
  }
}
