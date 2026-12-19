import type {
  FormAvatarLayoutNode,
  FormDescriptionsLayoutNode,
  FormDisplayLayoutNode,
  FormLinkLayoutNode,
  FormParagraphLayoutNode,
  FormStatisticLayoutNode,
  FormTooltipLayoutNode,
  FormWatermarkLayoutNode,
} from '@/types/api';

/**
 * 展示/辅助类布局节点的设计器规范化与校验（与 server/app/module/form/lib/display.ts 规则保持一致）：
 * - 设计器规则（props）→ 规范化展示节点（保存/导入/导出）；
 * - 展示节点不建业务列、不入记录入参，绘制由运行时 RuntimeDisplayNode 负责。
 */
export type DisplayNodeKind = 'statistic' | 'link' | 'tooltip' | 'watermark' | 'avatar' | 'descriptions' | 'paragraph';

/** 展示节点类型 → 设计器拖拽规则名（与 form-schema 的展示节点识别对齐） */
export const DISPLAY_NODE_NAMES: Record<DisplayNodeKind, string> = {
  statistic: 'lcStatistic',
  link: 'lcLink',
  tooltip: 'lcTooltip',
  watermark: 'lcWatermark',
  avatar: 'lcAvatar',
  descriptions: 'lcDescriptions',
  paragraph: 'lcParagraph',
};

export const DISPLAY_NODE_LABELS: Record<DisplayNodeKind, string> = {
  statistic: '统计数值',
  link: '链接',
  tooltip: '文字提示',
  watermark: '水印',
  avatar: '头像',
  descriptions: '描述列表',
  paragraph: '段落',
};

export const DISPLAY_NODE_KINDS = Object.keys(DISPLAY_NODE_NAMES) as DisplayNodeKind[];

const TAG_KINDS: Record<string, DisplayNodeKind> = Object.fromEntries(
  DISPLAY_NODE_KINDS.map((kind) => [DISPLAY_NODE_NAMES[kind], kind]),
);

export function isDisplayNodeKind(value: string): value is DisplayNodeKind {
  return (DISPLAY_NODE_KINDS as string[]).includes(value);
}

/** 识别设计器规则/规范化节点属于哪种展示节点：优先拖拽规则名，其次 props.lcBizType 标记 */
export function detectDisplayNodeKind(tag: string, props: Record<string, unknown>): DisplayNodeKind | null {
  if (TAG_KINDS[tag]) {
    return TAG_KINDS[tag];
  }
  const marker = props.lcBizType;
  return typeof marker === 'string' && isDisplayNodeKind(marker) ? marker : null;
}

const HTTP_URL_RE = /^https?:\/\/[^\s]+$/;
const SITE_PATH_RE = /^\/(?!\/)[^\s]*$/;
const IMAGE_DATA_RE = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i;
const URL_MAX_LENGTH = 500;
const IMAGE_URL_MAX_LENGTH = 2000;

/** 安全链接地址：仅 http(s):// 或站内绝对路径（禁止 //、javascript:、data: 等） */
export function isSafeLinkUrl(raw: string): boolean {
  return raw.length <= URL_MAX_LENGTH && (HTTP_URL_RE.test(raw) || SITE_PATH_RE.test(raw));
}

/** 安全 http(s) 地址（iframe 等仅允许 http/https） */
export function isSafeHttpUrl(raw: string): boolean {
  return raw.length <= URL_MAX_LENGTH && HTTP_URL_RE.test(raw);
}

/** 安全图片地址：http(s)://、站内路径或 data:image base64 数据 */
export function isSafeImageUrl(raw: string): boolean {
  return (
    raw.length <= IMAGE_URL_MAX_LENGTH && (HTTP_URL_RE.test(raw) || SITE_PATH_RE.test(raw) || IMAGE_DATA_RE.test(raw))
  );
}

/** 外部 http(s) 地址在新标签页打开时附加 rel */
export function isExternalHttpUrl(raw: string): boolean {
  return HTTP_URL_RE.test(raw);
}

function numericValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function readInt(value: unknown, fallback: number, min: number, max: number, errorMessage: string): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = numericValue(value);
  if (parsed === null || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(errorMessage);
  }
  return parsed;
}

function readNumber(value: unknown, fallback: number, min: number, max: number, errorMessage: string): number {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = numericValue(value);
  if (parsed === null || parsed < min || parsed > max) {
    throw new Error(errorMessage);
  }
  return parsed;
}

function readText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return fallback;
}

function readBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function parseJsonProp(value: unknown, subject: string, fallback: unknown): unknown {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    return fallback;
  }
  if (typeof value !== 'string') {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${subject} JSON 格式不正确`);
  }
}

function normalizeStatisticProps(props: Record<string, unknown>): FormStatisticLayoutNode {
  const rawValue = props.value;
  const value = numericValue(rawValue);
  if (rawValue !== undefined && rawValue !== null && rawValue !== '' && value === null) {
    throw new Error('统计数值的值必须为数字');
  }
  if (Math.abs(value ?? 0) > 1e15) {
    throw new Error('统计数值的值超出允许范围');
  }
  return {
    type: 'statistic',
    title: readText(props.title),
    value: value ?? 0,
    precision: readInt(props.precision, 0, 0, 6, '统计数值的小数位数必须为 0-6 的整数'),
    prefix: readText(props.prefix),
    suffix: readText(props.suffix),
  };
}

function normalizeLinkProps(props: Record<string, unknown>): FormLinkLayoutNode {
  const href = readText(props.href);
  if (!href || !isSafeLinkUrl(href)) {
    throw new Error('链接地址不合法，需为 http(s) 地址或站内路径');
  }
  const content = readText(props.content) || href;
  const rawType = props.linkType;
  const linkType =
    typeof rawType === 'string' && ['default', 'primary', 'success', 'warning', 'danger', 'info'].includes(rawType)
      ? (rawType as FormLinkLayoutNode['linkType'])
      : 'default';
  return { type: 'link', content, href, linkType, underline: readBool(props.underline, true) };
}

function normalizeTooltipProps(props: Record<string, unknown>): FormTooltipLayoutNode {
  const rawPlacement = props.placement;
  const placement =
    typeof rawPlacement === 'string' && ['top', 'bottom', 'left', 'right'].includes(rawPlacement)
      ? (rawPlacement as FormTooltipLayoutNode['placement'])
      : 'top';
  const rawEffect = props.effect;
  const effect =
    typeof rawEffect === 'string' && ['dark', 'light'].includes(rawEffect)
      ? (rawEffect as FormTooltipLayoutNode['effect'])
      : 'dark';
  return {
    type: 'tooltip',
    content: readText(props.content) || '提示',
    text: readText(props.text) || '悬停查看',
    placement,
    effect,
  };
}

function normalizeWatermarkProps(props: Record<string, unknown>): FormWatermarkLayoutNode {
  return {
    type: 'watermark',
    content: readText(props.content) || '内部资料',
    fontSize: readInt(props.fontSize, 16, 12, 120, '水印的字号必须为 12-120 的整数'),
    opacity: readNumber(props.opacity, 0.2, 0.05, 1, '水印的透明度必须在 0.05 到 1 之间'),
    rotate: readNumber(props.rotate, -22, -180, 180, '水印的旋转角度必须在 -180 到 180 之间'),
    gap: readInt(props.gap, 100, 20, 400, '水印的间距必须为 20-400 的整数'),
    height: readInt(props.height, 120, 40, 600, '水印的高度必须为 40-600 的整数'),
  };
}

function normalizeAvatarProps(props: Record<string, unknown>): FormAvatarLayoutNode {
  const src = readText(props.src);
  if (src && !isSafeImageUrl(src)) {
    throw new Error('头像图片地址不合法，需为 http(s) 地址、站内路径或 data:image 数据');
  }
  const rawShape = props.shape;
  const shape = rawShape === 'square' ? 'square' : 'circle';
  return {
    type: 'avatar',
    src,
    text: readText(props.text),
    shape,
    size: readInt(props.size, 48, 16, 160, '头像尺寸必须为 16-160 的整数'),
  };
}

function normalizeDescriptionsProps(props: Record<string, unknown>): FormDescriptionsLayoutNode {
  const rawItems = parseJsonProp(props.descriptionsItems, '描述列表的描述项', []);
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new Error('描述列表至少需要一个描述项');
  }
  if (rawItems.length > 30) {
    throw new Error('描述列表最多支持 30 个描述项');
  }
  const items = rawItems.map((rawItem, index) => {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new Error(`描述列表第 ${index + 1} 项格式错误`);
    }
    const entry = rawItem as Record<string, unknown>;
    return { label: readText(entry.label), value: readText(entry.value) };
  });
  return {
    type: 'descriptions',
    title: readText(props.title),
    columns: readInt(props.columns, 2, 1, 4, '描述列表的列数必须为 1-4 的整数'),
    border: readBool(props.border, true),
    items,
  };
}

function normalizeParagraphProps(props: Record<string, unknown>): FormParagraphLayoutNode {
  const rawAlign = props.align;
  const align = rawAlign === 'center' || rawAlign === 'right' ? rawAlign : 'left';
  const rawContent = props.content === undefined || props.content === null ? '' : props.content;
  if (typeof rawContent !== 'string') {
    throw new Error('段落的内容必须是字符串');
  }
  if (rawContent.length > 2000) {
    throw new Error('段落的内容不能超过 2000 个字符');
  }
  return { type: 'paragraph', content: rawContent, align };
}

/** 设计器规则 props → 规范化展示节点（保存/导入/导出时校验） */
export function normalizeDisplayRuleNode(kind: DisplayNodeKind, props: Record<string, unknown>): FormDisplayLayoutNode {
  switch (kind) {
    case 'statistic':
      return normalizeStatisticProps(props);
    case 'link':
      return normalizeLinkProps(props);
    case 'tooltip':
      return normalizeTooltipProps(props);
    case 'watermark':
      return normalizeWatermarkProps(props);
    case 'avatar':
      return normalizeAvatarProps(props);
    case 'descriptions':
      return normalizeDescriptionsProps(props);
    case 'paragraph':
      return normalizeParagraphProps(props);
  }
}
