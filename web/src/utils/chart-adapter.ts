import { nextTick, onBeforeUnmount, onMounted, watch, type Ref } from 'vue';
import * as echarts from 'echarts/core';
import { BarChart, FunnelChart, GaugeChart, LineChart, PieChart, RadarChart, ScatterChart } from 'echarts/charts';
import {
  GridComponent,
  LegendComponent,
  RadarComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useSettingsStore } from '@/stores/settings';
import { cssToken } from '@/utils/theme-tokens';

/**
 * 共享 ECharts 渲染适配器（看板图表、表单图表组件、后续 #37 看板增强复用）：
 * - 统一注册 ECharts 模块（折线/柱状/饼/漏斗/仪表盘/雷达/散点）；
 * - 画布内的 JS 调色板经 cssToken() 读取当前主题的 --lc-chart-* 令牌（随主题切换重绘）；
 * - useEChartRenderer 负责初始化、ResizeObserver 自适应、主题切换重绘与销毁。
 */
echarts.use([
  BarChart,
  FunnelChart,
  GaugeChart,
  LineChart,
  PieChart,
  RadarChart,
  ScatterChart,
  GridComponent,
  LegendComponent,
  RadarComponent,
  TitleComponent,
  TooltipComponent,
  CanvasRenderer,
]);

export { echarts };

export type ChartInstance = ReturnType<typeof echarts.init>;
export type ChartOption = Parameters<ChartInstance['setOption']>[0];

export interface ChartPalette {
  colors: string[];
  text: string;
  textStrong: string;
  grid: string;
  axis: string;
  tooltip: {
    backgroundColor: string;
    borderColor: string;
    borderWidth: number;
    textStyle: { color: string; fontSize: number };
  };
}

/** 读取当前主题（html.dark / html.light）下 --lc-chart-* 语义令牌，供 ECharts 画布 JS 调色板使用 */
export function readChartPalette(): ChartPalette {
  return {
    colors: Array.from({ length: 8 }, (_, index) => cssToken(`--lc-chart-${index + 1}`)),
    text: cssToken('--lc-chart-text'),
    textStrong: cssToken('--lc-chart-text-strong'),
    grid: cssToken('--lc-chart-grid'),
    axis: cssToken('--lc-chart-axis'),
    tooltip: {
      backgroundColor: cssToken('--lc-chart-tooltip-bg'),
      borderColor: cssToken('--lc-chart-tooltip-border'),
      borderWidth: 1,
      textStyle: { color: cssToken('--lc-chart-tooltip-text'), fontSize: 12 },
    },
  };
}

export interface EChartRendererOptions {
  /** 生成 ECharts option；返回 null 表示清空当前画布（如空数据/加载态） */
  buildOption: () => ChartOption | null;
  /** 触发重绘的响应式来源（数据/配置/状态）；返回数组，任一元素变化即重绘 */
  watchSources?: () => unknown[];
  /** option 生成或 setOption 失败时回调（调用方可切换为错误态，避免整页崩溃） */
  onError?: (error: unknown) => void;
}

/**
 * 组合式函数：在 canvasRef 挂载 ECharts 实例并随数据/主题/resize 更新。
 * 主题切换时等待 html 主题类更新后按新主题令牌重绘；卸载时释放实例与观察器。
 */
export function useEChartRenderer(canvasRef: Ref<HTMLElement | null>, options: EChartRendererOptions) {
  const settings = useSettingsStore();
  let instance: ChartInstance | null = null;
  let observer: ResizeObserver | null = null;

  function render(): void {
    if (!canvasRef.value) {
      return;
    }
    let option: ChartOption | null;
    try {
      option = options.buildOption();
    } catch (error) {
      if (instance) {
        instance.clear();
      }
      options.onError?.(error);
      return;
    }
    if (!option) {
      if (instance) {
        instance.clear();
      }
      return;
    }
    try {
      if (!instance) {
        instance = echarts.init(canvasRef.value);
      }
      instance.setOption(option, true);
    } catch (error) {
      if (instance) {
        instance.clear();
      }
      options.onError?.(error);
    }
  }

  async function renderAfterTick(): Promise<void> {
    await nextTick();
    render();
  }

  watch(
    () => (options.watchSources ? options.watchSources() : []),
    renderAfterTick,
  );

  // 主题切换：等待 html 主题类更新后按新主题令牌重绘图表
  watch(() => settings.theme, renderAfterTick);

  function observeElement(element: HTMLElement | null): void {
    observer?.disconnect();
    observer = null;
    if (element && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        instance?.resize();
      });
      observer.observe(element);
    }
  }

  // 画布元素随空态/就绪态切换出现或重建时：重新绑定观察器并渲染
  watch(canvasRef, (element) => {
    if (instance && element !== instance.getDom()) {
      instance.dispose();
      instance = null;
    }
    observeElement(element);
    if (element) {
      render();
    }
  });

  onMounted(() => {
    observeElement(canvasRef.value);
    render();
  });

  onBeforeUnmount(() => {
    observer?.disconnect();
    observer = null;
    instance?.dispose();
    instance = null;
  });

  return { render };
}
