import { ApiError } from '../../../lib/api_response.ts';
import { assertSafeJsonValue } from './chart.ts';

/** Mermaid 图表类型白名单（9 种，与 web/src/utils/mermaid-adapter.ts 保持一致） */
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
export type FormMermaidDiagramType = (typeof MERMAID_DIAGRAM_TYPES)[number];

/** Mermaid 主题：auto 跟随应用双主题，其余为 Mermaid 内置主题 */
export const MERMAID_THEMES = ['auto', 'default', 'dark', 'forest', 'neutral', 'base'] as const;
export type FormMermaidTheme = (typeof MERMAID_THEMES)[number];

/** Mermaid 布局节点（展示类组件：存源码/初始化配置/主题，不建业务列；安全渲染由前端适配器负责） */
export interface FormMermaidLayoutNode {
  type: 'mermaid';
  diagramType: FormMermaidDiagramType;
  /** 图表卡片标题（空串不显示标题区） */
  title: string;
  /** Mermaid 源码（保留原始缩进与换行；非空、最长 20000 字符） */
  content: string;
  /** Mermaid 初始化配置（普通 JSON 对象，禁止覆盖安全级别；最长 4000 字符） */
  config: Record<string, unknown>;
  theme: FormMermaidTheme;
}

const MERMAID_TITLE_MAX_LENGTH = 64;
const MERMAID_CONTENT_MAX_LENGTH = 20_000;
const MERMAID_CONFIG_MAX_SIZE = 4000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Mermaid 布局节点规范化：diagramType 白名单、内容非空且保真、config 安全 JSON、主题白名单 */
export function normalizeMermaidNode(input: Record<string, unknown>): FormMermaidLayoutNode {
  const rawType = input.diagramType;
  if (typeof rawType !== 'string' || !(MERMAID_DIAGRAM_TYPES as readonly string[]).includes(rawType)) {
    throw new ApiError(400, `不支持的 Mermaid 图表类型「${String(rawType ?? '')}」`);
  }
  const diagramType = rawType as FormMermaidDiagramType;

  let title = '';
  if (input.title !== undefined && input.title !== null) {
    if (typeof input.title !== 'string') {
      throw new ApiError(400, 'Mermaid 图表的标题必须是字符串');
    }
    title = input.title.trim();
    if (title.length > MERMAID_TITLE_MAX_LENGTH) {
      throw new ApiError(400, `Mermaid 图表的标题不能超过 ${MERMAID_TITLE_MAX_LENGTH} 个字符`);
    }
  }
  const subject = title ? `Mermaid 图表「${title}」` : 'Mermaid 图表';

  if (input.content === undefined || input.content === null) {
    throw new ApiError(400, `${subject}的源码不能为空`);
  }
  if (typeof input.content !== 'string') {
    throw new ApiError(400, `${subject}的源码必须为字符串`);
  }
  const content = input.content;
  if (content.trim() === '') {
    throw new ApiError(400, `${subject}的源码不能为空`);
  }
  if (content.length > MERMAID_CONTENT_MAX_LENGTH) {
    throw new ApiError(400, `${subject}的源码不能超过 ${MERMAID_CONTENT_MAX_LENGTH} 个字符`);
  }

  let config: Record<string, unknown> = {};
  if (input.config !== undefined && input.config !== null) {
    if (!isPlainObject(input.config)) {
      throw new ApiError(400, `${subject}的配置必须为 JSON 对象`);
    }
    assertSafeJsonValue(input.config, subject);
    const serialized = JSON.stringify(input.config);
    if (serialized.length > MERMAID_CONFIG_MAX_SIZE) {
      throw new ApiError(400, `${subject}的配置不能超过 ${MERMAID_CONFIG_MAX_SIZE} 个字符`);
    }
    config = JSON.parse(serialized) as Record<string, unknown>;
  }

  let theme: FormMermaidTheme = 'auto';
  if (input.theme !== undefined && input.theme !== null && input.theme !== '') {
    if (typeof input.theme !== 'string' || !(MERMAID_THEMES as readonly string[]).includes(input.theme)) {
      throw new ApiError(400, `不支持的 Mermaid 主题「${String(input.theme)}」`);
    }
    theme = input.theme as FormMermaidTheme;
  }

  return { type: 'mermaid', diagramType, title, content, config, theme };
}
