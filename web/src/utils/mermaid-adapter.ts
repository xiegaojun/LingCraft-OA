/**
 * 共享 Mermaid 渲染适配器（表单 Mermaid 图表组件、后续 #37 看板增强复用）：
 * - 动态 import('mermaid') 按需加载（控制首屏包体积）；
 * - 固定 securityLevel: 'strict' 且不允许调用方配置覆盖，防 XSS；渲染失败抛出可读错误（调用方显示错误态）；
 * - 主题 auto 跟随应用双主题（深色 → dark，浅色 → default），也可显式指定 Mermaid 内置主题。
 */
export const MERMAID_DIAGRAM_TYPES = [
  'flowDiagram',
  'sequenceDiagram',
  'classDiagram',
  'stateDiagram',
  'quadrantDiagram',
  'mindmapDiagram',
  'timelineDiagram',
  'packetDiagram',
  'kanbanDiagram',
] as const;
export type MermaidDiagramType = (typeof MERMAID_DIAGRAM_TYPES)[number];

/** Mermaid 图表类型中文名（设计器标签/错误提示共用） */
export const MERMAID_DIAGRAM_LABELS: Record<MermaidDiagramType, string> = {
  flowDiagram: '流程图',
  sequenceDiagram: '时序图',
  classDiagram: '类图',
  stateDiagram: '状态图',
  quadrantDiagram: '象限图',
  mindmapDiagram: '思维导图',
  timelineDiagram: '时间线图',
  packetDiagram: '数据包图',
  kanbanDiagram: '看板图',
};

export const MERMAID_THEMES = ['auto', 'default', 'dark', 'forest', 'neutral', 'base'] as const;
export type MermaidTheme = (typeof MERMAID_THEMES)[number];

export interface MermaidRenderOptions {
  /** 主题：auto 跟随应用双主题；其余为 Mermaid 内置主题 */
  theme?: MermaidTheme;
  /** 应用当前是否为深色主题（theme 为 auto 时生效） */
  appDark?: boolean;
  /** 额外 Mermaid 初始化配置（不能覆盖 securityLevel / startOnLoad / suppressErrorRendering / theme） */
  config?: Record<string, unknown>;
}

export interface MermaidRenderResult {
  svg: string;
  diagramType: string;
}

let renderSeq = 0;
let mermaidLoader: Promise<typeof import('mermaid')> | null = null;

async function loadMermaid(): Promise<(typeof import('mermaid'))['default']> {
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid');
  }
  const mod = await mermaidLoader;
  return mod.default;
}

/** 只允许用户配置非安全关键项：安全级别/自动启动/错误 SVG 注入/主题均由适配器固定控制 */
function sanitizeConfig(config: unknown): Record<string, unknown> {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return {};
  }
  const source = config as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === 'securityLevel' || key === 'startOnLoad' || key === 'suppressErrorRendering' || key === 'theme') {
      continue;
    }
    result[key] = value;
  }
  return result;
}

/** 将 Mermaid 抛出的错误压缩成单行短消息（避免把整段堆栈显示在页面） */
export function summarizeMermaidError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '');
  const text = firstLine || '渲染失败';
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

let renderChain: Promise<void> = Promise.resolve();

/**
 * 渲染 Mermaid 源码为 SVG 字符串（非法源码抛出错误，不向页面注入错误 SVG）。
 * mermaid.initialize / render 共享全局实例与配置，这里串行排队执行，避免同页多张 Mermaid 图表并发渲染互相干扰。
 */
export function renderMermaidSvg(source: string, options: MermaidRenderOptions = {}): Promise<MermaidRenderResult> {
  const task = renderChain.then(() => renderMermaidSvgInternal(source, options));
  renderChain = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

async function renderMermaidSvgInternal(
  source: string,
  options: MermaidRenderOptions = {},
): Promise<MermaidRenderResult> {
  if (typeof source !== 'string' || source.trim() === '') {
    throw new Error('源码不能为空');
  }
  const mermaid = await loadMermaid();
  const theme =
    options.theme && options.theme !== 'auto' ? options.theme : options.appDark === true ? 'dark' : 'default';
  await mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
  });
  renderSeq += 1;
  const id = `lc-mermaid-${renderSeq}`;
  const config = { ...sanitizeConfig(options.config), theme } as Parameters<typeof mermaid.initialize>[0];
  const result = await mermaid.render(id, source, { config });
  if (!result || typeof result.svg !== 'string' || !/<svg[\s>]/i.test(result.svg)) {
    throw new Error('未生成有效的 SVG');
  }
  return { svg: result.svg, diagramType: typeof result.diagramType === 'string' ? result.diagramType : '' };
}
