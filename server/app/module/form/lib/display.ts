import { ApiError } from '../../../lib/api_response.ts';
import { normalizeBooleanField } from './chart.ts';

/** 链接类型白名单（映射 Element Plus el-link type） */
export const LINK_TYPES = ['default', 'primary', 'success', 'warning', 'danger', 'info'] as const;
export type FormLinkType = (typeof LINK_TYPES)[number];

export const TOOLTIP_PLACEMENTS = ['top', 'bottom', 'left', 'right'] as const;
export type FormTooltipPlacement = (typeof TOOLTIP_PLACEMENTS)[number];

export const TOOLTIP_EFFECTS = ['dark', 'light'] as const;
export type FormTooltipEffect = (typeof TOOLTIP_EFFECTS)[number];

export const AVATAR_SHAPES = ['circle', 'square'] as const;
export type FormAvatarShape = (typeof AVATAR_SHAPES)[number];

export const PARAGRAPH_ALIGNS = ['left', 'center', 'right'] as const;
export type FormParagraphAlign = (typeof PARAGRAPH_ALIGNS)[number];

/** 统计数值展示节点（elStatistic：标题/数值/精度/前后缀，不建业务列） */
export interface FormStatisticLayoutNode {
  type: 'statistic';
  title: string;
  value: number;
  precision: number;
  prefix: string;
  suffix: string;
}

/** 链接展示节点（elLink：文字 + 安全地址，仅允许 http(s):// 或站内路径） */
export interface FormLinkLayoutNode {
  type: 'link';
  content: string;
  href: string;
  linkType: FormLinkType;
  underline: boolean;
}

/** 文字提示展示节点（elTooltip：展示文字 + 悬停提示内容） */
export interface FormTooltipLayoutNode {
  type: 'tooltip';
  content: string;
  text: string;
  placement: FormTooltipPlacement;
  effect: FormTooltipEffect;
}

/** 水印展示节点（elWatermark：平铺水印区域） */
export interface FormWatermarkLayoutNode {
  type: 'watermark';
  content: string;
  fontSize: number;
  opacity: number;
  rotate: number;
  gap: number;
  height: number;
}

/** 头像展示节点（elAvatar：图片或文字头像） */
export interface FormAvatarLayoutNode {
  type: 'avatar';
  src: string;
  text: string;
  shape: FormAvatarShape;
  size: number;
}

/** 描述列表展示节点（elDescriptions：标签-内容对） */
export interface FormDescriptionsLayoutNode {
  type: 'descriptions';
  title: string;
  columns: number;
  border: boolean;
  items: Array<{ label: string; value: string }>;
}

/** 段落展示节点（paragraph：保留换行的多行文本） */
export interface FormParagraphLayoutNode {
  type: 'paragraph';
  content: string;
  align: FormParagraphAlign;
}

/** 展示类布局节点联合类型（不建业务列、不入记录入参） */
export type FormDisplayLayoutNode =
  | FormStatisticLayoutNode
  | FormLinkLayoutNode
  | FormTooltipLayoutNode
  | FormWatermarkLayoutNode
  | FormAvatarLayoutNode
  | FormDescriptionsLayoutNode
  | FormParagraphLayoutNode;

const TITLE_MAX_LENGTH = 64;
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

interface TextOptions {
  fallback?: string;
  trim?: boolean;
  defaultWhenEmpty?: boolean;
}

function readNodeText(
  value: unknown,
  subject: string,
  label: string,
  maxLength: number,
  options: TextOptions = {},
): string {
  const fallback = options.fallback ?? '';
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, `${subject}的${label}必须是字符串`);
  }
  const text = options.trim === false ? value : value.trim();
  if (text.length > maxLength) {
    throw new ApiError(400, `${subject}的${label}不能超过 ${maxLength} 个字符`);
  }
  if (text === '' && options.defaultWhenEmpty) {
    return fallback;
  }
  return text;
}

function readInt(value: unknown, fallback: number, min: number, max: number, errorMessage: string): number {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, errorMessage);
  }
  return value;
}

function readNumber(value: unknown, fallback: number, min: number, max: number, errorMessage: string): number {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new ApiError(400, errorMessage);
  }
  return value;
}

function normalizeStatisticNode(input: Record<string, unknown>): FormStatisticLayoutNode {
  const title = readNodeText(input.title, '统计数值', '标题', TITLE_MAX_LENGTH);
  const rawValue = input.value;
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
    throw new ApiError(400, '统计数值的值必须为数字');
  }
  if (Math.abs(rawValue) > 1e15) {
    throw new ApiError(400, '统计数值的值超出允许范围');
  }
  return {
    type: 'statistic',
    title,
    value: rawValue,
    precision: readInt(input.precision, 0, 0, 6, '统计数值的小数位数必须为 0-6 的整数'),
    prefix: readNodeText(input.prefix, '统计数值', '前缀', 16),
    suffix: readNodeText(input.suffix, '统计数值', '后缀', 16),
  };
}

function normalizeLinkNode(input: Record<string, unknown>): FormLinkLayoutNode {
  const rawHref = input.href;
  if (typeof rawHref !== 'string' || !rawHref.trim()) {
    throw new ApiError(400, '链接地址不合法，需为 http(s) 地址或站内路径');
  }
  const href = rawHref.trim();
  if (!isSafeLinkUrl(href)) {
    throw new ApiError(400, '链接地址不合法，需为 http(s) 地址或站内路径');
  }
  let content = readNodeText(input.content, '链接', '文字', TITLE_MAX_LENGTH);
  if (content === '') {
    content = href;
  }
  let linkType: FormLinkType = 'default';
  if (input.linkType !== undefined && input.linkType !== null && input.linkType !== '') {
    if (typeof input.linkType !== 'string' || !(LINK_TYPES as readonly string[]).includes(input.linkType)) {
      throw new ApiError(400, `不支持的链接类型「${String(input.linkType)}」`);
    }
    linkType = input.linkType as FormLinkType;
  }
  const underline = normalizeBooleanField(input.underline, true, '链接', '下划线');
  return { type: 'link', content, href, linkType, underline };
}

function normalizeTooltipNode(input: Record<string, unknown>): FormTooltipLayoutNode {
  let placement: FormTooltipPlacement = 'top';
  if (input.placement !== undefined && input.placement !== null && input.placement !== '') {
    if (typeof input.placement !== 'string' || !(TOOLTIP_PLACEMENTS as readonly string[]).includes(input.placement)) {
      throw new ApiError(400, `不支持的提示位置「${String(input.placement)}」`);
    }
    placement = input.placement as FormTooltipPlacement;
  }
  let effect: FormTooltipEffect = 'dark';
  if (input.effect !== undefined && input.effect !== null && input.effect !== '') {
    if (typeof input.effect !== 'string' || !(TOOLTIP_EFFECTS as readonly string[]).includes(input.effect)) {
      throw new ApiError(400, `不支持的提示主题「${String(input.effect)}」`);
    }
    effect = input.effect as FormTooltipEffect;
  }
  return {
    type: 'tooltip',
    content: readNodeText(input.content, '文字提示', '提示内容', 200, { fallback: '提示', defaultWhenEmpty: true }),
    text: readNodeText(input.text, '文字提示', '提示文字', 100, { fallback: '悬停查看', defaultWhenEmpty: true }),
    placement,
    effect,
  };
}

function normalizeWatermarkNode(input: Record<string, unknown>): FormWatermarkLayoutNode {
  return {
    type: 'watermark',
    content: readNodeText(input.content, '水印', '内容', TITLE_MAX_LENGTH, {
      fallback: '内部资料',
      defaultWhenEmpty: true,
    }),
    fontSize: readInt(input.fontSize, 16, 12, 120, '水印的字号必须为 12-120 的整数'),
    opacity: readNumber(input.opacity, 0.2, 0.05, 1, '水印的透明度必须在 0.05 到 1 之间'),
    rotate: readNumber(input.rotate, -22, -180, 180, '水印的旋转角度必须在 -180 到 180 之间'),
    gap: readInt(input.gap, 100, 20, 400, '水印的间距必须为 20-400 的整数'),
    height: readInt(input.height, 120, 40, 600, '水印的高度必须为 40-600 的整数'),
  };
}

function normalizeAvatarNode(input: Record<string, unknown>): FormAvatarLayoutNode {
  let src = '';
  if (input.src !== undefined && input.src !== null && input.src !== '') {
    if (typeof input.src !== 'string') {
      throw new ApiError(400, '头像图片地址不合法，需为 http(s) 地址、站内路径或 data:image 数据');
    }
    src = input.src.trim();
    if (src !== '' && !isSafeImageUrl(src)) {
      throw new ApiError(400, '头像图片地址不合法，需为 http(s) 地址、站内路径或 data:image 数据');
    }
  }
  let shape: FormAvatarShape = 'circle';
  if (input.shape !== undefined && input.shape !== null && input.shape !== '') {
    if (typeof input.shape !== 'string' || !(AVATAR_SHAPES as readonly string[]).includes(input.shape)) {
      throw new ApiError(400, `不支持的头像形状「${String(input.shape)}」`);
    }
    shape = input.shape as FormAvatarShape;
  }
  return {
    type: 'avatar',
    src,
    text: readNodeText(input.text, '头像', '文字', 8),
    shape,
    size: readInt(input.size, 48, 16, 160, '头像尺寸必须为 16-160 的整数'),
  };
}

function normalizeDescriptionsNode(input: Record<string, unknown>): FormDescriptionsLayoutNode {
  const title = readNodeText(input.title, '描述列表', '标题', TITLE_MAX_LENGTH);
  const columns = readInt(input.columns, 2, 1, 4, '描述列表的列数必须为 1-4 的整数');
  const border = normalizeBooleanField(input.border, true, '描述列表', '边框');
  const rawItems = input.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ApiError(400, '描述列表至少需要一个描述项');
  }
  if (rawItems.length > 30) {
    throw new ApiError(400, '描述列表最多支持 30 个描述项');
  }
  const items = rawItems.map((rawItem, index) => {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new ApiError(400, `描述列表第 ${index + 1} 项格式错误`);
    }
    const item = rawItem as Record<string, unknown>;
    const label = readNodeText(item.label, '描述列表', `第 ${index + 1} 项的标签`, TITLE_MAX_LENGTH);
    const value = readNodeText(item.value, '描述列表', `第 ${index + 1} 项的内容`, 500);
    return { label, value };
  });
  return { type: 'descriptions', title, columns, border, items };
}

function normalizeParagraphNode(input: Record<string, unknown>): FormParagraphLayoutNode {
  let align: FormParagraphAlign = 'left';
  if (input.align !== undefined && input.align !== null && input.align !== '') {
    if (typeof input.align !== 'string' || !(PARAGRAPH_ALIGNS as readonly string[]).includes(input.align)) {
      throw new ApiError(400, `不支持的段落对齐方式「${String(input.align)}」`);
    }
    align = input.align as FormParagraphAlign;
  }
  return {
    type: 'paragraph',
    content: readNodeText(input.content, '段落', '内容', 2000, { trim: false }),
    align,
  };
}

/** 展示类叶子节点规范化：按节点类型分派；非展示叶子节点（布局容器/字段等）返回 null 交由调用方处理 */
export function normalizeDisplayNode(type: string, input: Record<string, unknown>): FormDisplayLayoutNode | null {
  switch (type) {
    case 'statistic':
      return normalizeStatisticNode(input);
    case 'link':
      return normalizeLinkNode(input);
    case 'tooltip':
      return normalizeTooltipNode(input);
    case 'watermark':
      return normalizeWatermarkNode(input);
    case 'avatar':
      return normalizeAvatarNode(input);
    case 'descriptions':
      return normalizeDescriptionsNode(input);
    case 'paragraph':
      return normalizeParagraphNode(input);
    default:
      return null;
  }
}
