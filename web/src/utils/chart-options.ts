import type { ChartOption, ChartPalette } from '@/utils/chart-adapter';

/** 表单图表组件类型（ECharts 10 种；pie 通过 doughnut 支持环形图） */
export const CHART_TYPES = [
  'line',
  'area',
  'bar',
  'stripe',
  'pie',
  'funnel',
  'gauge',
  'radar',
  'scatter',
  'custom',
] as const;
export type ChartType = (typeof CHART_TYPES)[number];

/** 图表类型中文名（设计器标签/错误提示共用） */
export const CHART_TYPE_LABELS: Record<ChartType, string> = {
  line: '折线图',
  area: '面积图',
  bar: '柱状图',
  stripe: '条形图',
  pie: '饼图',
  funnel: '漏斗图',
  gauge: '仪表盘',
  radar: '雷达图',
  scatter: '散点图',
  custom: '自定义图表',
};

/** 图表组件配置（布局节点 chart 的核心字段；dashboard #37 也可复用 buildChartOption） */
export interface ChartSpec {
  chartType: ChartType | string;
  data?: unknown;
  showLegend?: boolean;
  showLabel?: boolean;
  smooth?: boolean;
  doughnut?: boolean;
}

type DataRecord = Record<string, unknown>;

function asRecord(value: unknown): DataRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as DataRecord) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function toText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

interface NamedNumberSeries {
  name: string;
  data: number[];
}

interface ChartItem {
  name: string;
  value: number;
}

interface RadarIndicator {
  name: string;
  max: number;
}

interface ScatterSeries {
  name: string;
  data: Array<[number, number]>;
}

function readCategories(data: DataRecord): string[] {
  return asArray(data.categories)
    .map((item) => toText(item))
    .filter((item) => item !== '');
}

function readNumberSeries(data: DataRecord): NamedNumberSeries[] {
  return asArray(data.series)
    .map((entry, index) => {
      const record = asRecord(entry);
      return {
        name: toText(record.name) || `系列${index + 1}`,
        data: asArray(record.data).map((value) => toNumber(value)),
      };
    })
    .filter((series) => series.data.length > 0);
}

function readItems(data: DataRecord): ChartItem[] {
  return asArray(data.items)
    .map((entry, index) => {
      const record = asRecord(entry);
      return {
        name: toText(record.name) || `项${index + 1}`,
        value: toNumber(record.value),
      };
    })
    .filter((item) => item.name !== '');
}

function readRadarIndicators(data: DataRecord): RadarIndicator[] {
  return asArray(data.indicators)
    .map((entry, index) => {
      const record = asRecord(entry);
      const max = record.max;
      return {
        name: toText(record.name) || `指标${index + 1}`,
        max: typeof max === 'number' && Number.isFinite(max) && max > 0 ? max : 100,
      };
    })
    .filter((indicator) => indicator.name !== '');
}

function readRadarSeries(data: DataRecord): NamedNumberSeries[] {
  return readNumberSeries(data);
}

function readScatterSeries(data: DataRecord): ScatterSeries[] {
  return asArray(data.series)
    .map((entry, index) => {
      const record = asRecord(entry);
      const points: Array<[number, number]> = [];
      for (const pair of asArray(record.data)) {
        if (Array.isArray(pair) && pair.length >= 2) {
          points.push([toNumber(pair[0]), toNumber(pair[1])]);
        }
      }
      return {
        name: toText(record.name) || `系列${index + 1}`,
        data: points,
      };
    })
    .filter((series) => series.data.length > 0);
}

/** 图表是否为空数据（运行时显示空态占位而不是崩溃/空白画布） */
export function isChartDataEmpty(spec: ChartSpec): boolean {
  const data = asRecord(spec.data);
  const chartType = spec.chartType as ChartType;
  switch (chartType) {
    case 'line':
    case 'area':
    case 'bar':
    case 'stripe':
      return readCategories(data).length === 0 || readNumberSeries(data).length === 0;
    case 'pie':
    case 'funnel':
      return readItems(data).length === 0;
    case 'gauge':
      return !(typeof data.value === 'number' && Number.isFinite(data.value));
    case 'radar':
      return readRadarIndicators(data).length === 0 || readRadarSeries(data).length === 0;
    case 'scatter':
      return readScatterSeries(data).length === 0;
    case 'custom': {
      const option = data.option;
      if (!option || typeof option !== 'object' || Array.isArray(option)) {
        return true;
      }
      return Object.keys(option as DataRecord).length === 0;
    }
    default:
      throw new Error(`不支持的图表类型「${String(spec.chartType ?? '')}」`);
  }
}

function legendOption(palette: ChartPalette, show: boolean, position: 'top' | 'bottom' = 'bottom') {
  return show
    ? {
        type: 'scroll',
        [position]: 0,
        textStyle: { fontSize: 11, color: palette.textStrong },
      }
    : { show: false };
}

function categoryAxis(labels: string[], palette: ChartPalette, inverse = false) {
  return {
    type: 'category',
    data: labels,
    inverse,
    axisLabel: { fontSize: 11, color: palette.text, hideOverlap: true },
    axisLine: { lineStyle: { color: palette.axis } },
    axisTick: { show: false },
  };
}

function valueAxis(palette: ChartPalette) {
  return {
    type: 'value',
    axisLabel: { fontSize: 11, color: palette.text },
    splitLine: { lineStyle: { color: palette.grid } },
  };
}

function labelOption(palette: ChartPalette, show: boolean, position: 'top' | 'right' | 'inside') {
  return show ? { show: true, position, fontSize: 11, color: palette.textStrong } : { show: false };
}

/** ECharts 6：用 outerBounds 取代已弃用的 grid.containLabel，保持坐标轴标签不溢出画布 */
function gridWithOuterBounds(rect: { left: number; right: number; top: number; bottom: number }) {
  return { ...rect, outerBounds: { ...rect }, outerBoundsContain: 'axisLabel' as const };
}

/**
 * 按图表规格与当前主题调色板生成 ECharts option。
 * 空数据返回带空坐标轴的合法 option（由调用方决定是否显示空态）；配置非法时抛出可读错误。
 */
export function buildChartOption(spec: ChartSpec, palette: ChartPalette): ChartOption {
  const data = asRecord(spec.data);
  const showLegend = spec.showLegend !== false;
  const showLabel = spec.showLabel === true;
  const smooth = spec.smooth !== false;
  const chartType = spec.chartType as ChartType;

  switch (chartType) {
    case 'line':
    case 'area':
    case 'bar':
    case 'stripe': {
      const categories = readCategories(data);
      const series = readNumberSeries(data);
      const isHorizontal = chartType === 'stripe';
      const isLine = chartType === 'line' || chartType === 'area';
      const legend = legendOption(palette, showLegend && series.length > 0, 'top');
      const base = {
        color: palette.colors,
        tooltip: { trigger: 'axis', ...palette.tooltip },
        legend,
        grid: gridWithOuterBounds({
          left: 8,
          right: isHorizontal ? 28 : 12,
          top: showLegend && series.length > 0 ? 32 : 16,
          bottom: 8,
        }),
      };
      const xAxis = isHorizontal ? valueAxis(palette) : categoryAxis(categories, palette);
      const yAxis = isHorizontal ? categoryAxis(categories, palette, true) : valueAxis(palette);
      return {
        ...base,
        xAxis,
        yAxis,
        series: series.map((entry) => {
          if (isLine) {
            return {
              type: 'line',
              name: entry.name,
              data: entry.data,
              smooth,
              symbolSize: 6,
              lineStyle: { width: 2 },
              ...(chartType === 'area' ? { areaStyle: { opacity: 0.18 } } : {}),
              label: labelOption(palette, showLabel, 'top'),
            };
          }
          return {
            type: 'bar',
            name: entry.name,
            data: entry.data,
            barMaxWidth: isHorizontal ? 24 : 36,
            itemStyle: { borderRadius: isHorizontal ? [0, 4, 4, 0] : [4, 4, 0, 0] },
            label: labelOption(palette, showLabel, isHorizontal ? 'right' : 'top'),
          };
        }),
      };
    }
    case 'pie': {
      const items = readItems(data);
      const hasLegend = showLegend && items.length > 0;
      return {
        color: palette.colors,
        tooltip: { trigger: 'item', ...palette.tooltip },
        legend: legendOption(palette, hasLegend, 'bottom'),
        series: [
          {
            type: 'pie',
            radius: spec.doughnut === true ? ['42%', '68%'] : '68%',
            center: ['50%', hasLegend ? '44%' : '50%'],
            avoidLabelOverlap: true,
            label: { show: showLabel, fontSize: 11, color: palette.textStrong },
            labelLine: { show: showLabel, lineStyle: { color: palette.axis } },
            data: items,
          },
        ],
      };
    }
    case 'funnel': {
      const items = readItems(data);
      const hasLegend = showLegend && items.length > 0;
      return {
        color: palette.colors,
        tooltip: { trigger: 'item', ...palette.tooltip },
        legend: legendOption(palette, hasLegend, 'bottom'),
        series: [
          {
            type: 'funnel',
            left: '10%',
            width: '80%',
            top: hasLegend ? 36 : 12,
            bottom: hasLegend ? 28 : 12,
            sort: 'descending',
            gap: 2,
            label: { show: showLabel, position: 'inside', fontSize: 11, color: palette.textStrong },
            data: items,
          },
        ],
      };
    }
    case 'gauge': {
      const rawValue = data.value;
      const value = typeof rawValue === 'number' && Number.isFinite(rawValue) ? rawValue : 0;
      const rawMin = data.min;
      const min = typeof rawMin === 'number' && Number.isFinite(rawMin) ? rawMin : 0;
      const rawMax = data.max;
      const parsedMax = typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 100;
      const max = parsedMax > min ? parsedMax : min + 1;
      const name = toText(data.name);
      return {
        color: palette.colors,
        tooltip: { ...palette.tooltip },
        series: [
          {
            type: 'gauge',
            min,
            max,
            progress: { show: true, width: 12 },
            axisLine: { lineStyle: { width: 12 } },
            axisTick: { show: false },
            splitLine: { length: 8, lineStyle: { color: palette.axis } },
            axisLabel: { color: palette.text, fontSize: 10, distance: 14 },
            pointer: { show: true },
            title: { show: name !== '', color: palette.text, fontSize: 12 },
            detail: { fontSize: 22, fontWeight: 700, color: palette.textStrong, formatter: '{value}' },
            data: [{ value, name }],
          },
        ],
      };
    }
    case 'radar': {
      const indicators = readRadarIndicators(data);
      const series = readRadarSeries(data);
      const hasLegend = showLegend && series.length > 0;
      return {
        color: palette.colors,
        tooltip: { ...palette.tooltip },
        legend: legendOption(palette, hasLegend, 'bottom'),
        radar: {
          indicator: indicators.length > 0 ? indicators : [{ name: '指标', max: 100 }],
          center: ['50%', hasLegend ? '46%' : '52%'],
          radius: '62%',
          axisName: { color: palette.textStrong, fontSize: 11 },
          axisLine: { lineStyle: { color: palette.axis } },
          splitLine: { lineStyle: { color: palette.grid } },
          splitArea: { show: false },
        },
        series: [
          {
            type: 'radar',
            symbolSize: 4,
            data: series.map((entry) => ({
              name: entry.name,
              value: entry.data,
              areaStyle: { opacity: 0.18 },
              label: labelOption(palette, showLabel, 'top'),
            })),
          },
        ],
      };
    }
    case 'scatter': {
      const series = readScatterSeries(data);
      const hasLegend = showLegend && series.length > 0;
      return {
        color: palette.colors,
        tooltip: { trigger: 'item', ...palette.tooltip },
        legend: legendOption(palette, hasLegend, 'top'),
        grid: gridWithOuterBounds({ left: 8, right: 16, top: hasLegend ? 32 : 16, bottom: 8 }),
        xAxis: valueAxis(palette),
        yAxis: valueAxis(palette),
        series: series.map((entry) => ({
          type: 'scatter',
          name: entry.name,
          data: entry.data,
          symbolSize: 9,
          label: labelOption(palette, showLabel, 'top'),
        })),
      };
    }
    case 'custom': {
      const option = data.option;
      if (!option || typeof option !== 'object' || Array.isArray(option)) {
        throw new Error('自定义图表配置（option）必须为 JSON 对象');
      }
      const merged = { ...(option as DataRecord) };
      if (merged.color === undefined) {
        merged.color = palette.colors;
      }
      if (merged.backgroundColor === undefined) {
        merged.backgroundColor = 'transparent';
      }
      return merged as ChartOption;
    }
    default:
      throw new Error(`不支持的图表类型「${String(spec.chartType ?? '')}」`);
  }
}
