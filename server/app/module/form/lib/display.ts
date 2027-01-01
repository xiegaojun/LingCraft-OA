import { ApiError } from '../../../lib/api_response.ts';
import { parseEventScripts } from '../../../lib/script.ts';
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

export const BARCODE_FORMATS = ['CODE128', 'CODE39', 'EAN13'] as const;
export type FormBarcodeFormat = (typeof BARCODE_FORMATS)[number];

export const QRCODE_LEVELS = ['L', 'M', 'Q', 'H'] as const;
export type FormQrcodeLevel = (typeof QRCODE_LEVELS)[number];

export const DROPDOWN_TRIGGERS = ['click', 'hover'] as const;
export type FormDropdownTrigger = (typeof DROPDOWN_TRIGGERS)[number];

const BUTTON_STYLES = ['default', 'primary', 'success', 'warning', 'danger', 'info'] as const;
type FormButtonStyle = (typeof BUTTON_STYLES)[number];
const DROPDOWN_ITEM_EVENT_NAMES = ['click'] as const;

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

/** Markdown 展示节点（运行时经 marked + DOMPurify 安全渲染，防 XSS） */
export interface FormMarkdownLayoutNode {
  type: 'markdown';
  title: string;
  content: string;
}

/** 条形码展示节点（barCodeBox：运行时由 JsBarcode 渲染 SVG） */
export interface FormBarcodeLayoutNode {
  type: 'barcode';
  content: string;
  format: FormBarcodeFormat;
  width: number;
  height: number;
  showText: boolean;
}

/** 二维码展示节点（qrCodeBox：运行时由 qrcode 生成图片） */
export interface FormQrcodeLayoutNode {
  type: 'qrcode';
  content: string;
  size: number;
  level: FormQrcodeLevel;
}

/** 音频展示节点（audioBox：文件域直链或 http(s) 地址） */
export interface FormAudioLayoutNode {
  type: 'audio';
  title: string;
  src: string;
  autoplay: boolean;
  loop: boolean;
}

/** 视频展示节点（videoBox：文件域直链或 http(s) 地址） */
export interface FormVideoLayoutNode {
  type: 'video';
  title: string;
  src: string;
  poster: string;
  width: number;
  height: number;
  controls: boolean;
  autoplay: boolean;
  muted: boolean;
  loop: boolean;
}

/** iframe 内嵌页面节点（iframeBox：仅允许 http(s) 地址） */
export interface FormIframeLayoutNode {
  type: 'iframe';
  title: string;
  src: string;
  height: number;
  allowFullscreen: boolean;
}

/** 下拉菜单项（label/value/disabled，点击可执行用户脚本） */
export interface FormDropdownItem {
  label: string;
  value: string;
  disabled: boolean;
  events?: Record<string, string>;
}

/** 下拉菜单展示节点（fcDropdown：按钮 + 菜单项，点击菜单项可执行用户脚本） */
export interface FormDropdownLayoutNode {
  type: 'dropdown';
  label: string;
  trigger: FormDropdownTrigger;
  buttonStyle: FormButtonStyle;
  items: FormDropdownItem[];
}

/** 中文大写金额展示节点（chineseAmount：静态金额或按来源字段金额转人民币大写） */
export interface FormChineseAmountLayoutNode {
  type: 'chineseAmount';
  title: string;
  source: string;
  amount: number;
}

/** 时长展示节点（duration：静态秒数或按来源字段秒数格式化为天/时/分/秒） */
export interface FormDurationLayoutNode {
  type: 'duration';
  title: string;
  source: string;
  seconds: number;
}

/** 展示类布局节点联合类型（不建业务列、不入记录入参） */
export type FormDisplayLayoutNode =
  | FormStatisticLayoutNode
  | FormLinkLayoutNode
  | FormTooltipLayoutNode
  | FormWatermarkLayoutNode
  | FormAvatarLayoutNode
  | FormDescriptionsLayoutNode
  | FormParagraphLayoutNode
  | FormMarkdownLayoutNode
  | FormBarcodeLayoutNode
  | FormQrcodeLayoutNode
  | FormAudioLayoutNode
  | FormVideoLayoutNode
  | FormIframeLayoutNode
  | FormDropdownLayoutNode
  | FormChineseAmountLayoutNode
  | FormDurationLayoutNode;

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

const MARKDOWN_CONTENT_MAX_LENGTH = 20_000;

function normalizeMarkdownNode(input: Record<string, unknown>): FormMarkdownLayoutNode {
  const title = readNodeText(input.title, 'Markdown', '标题', TITLE_MAX_LENGTH);
  if (input.content === undefined || input.content === null) {
    throw new ApiError(400, 'Markdown 的内容不能为空');
  }
  if (typeof input.content !== 'string') {
    throw new ApiError(400, 'Markdown 的内容必须是字符串');
  }
  const content = input.content;
  if (content.trim() === '') {
    throw new ApiError(400, 'Markdown 的内容不能为空');
  }
  if (content.length > MARKDOWN_CONTENT_MAX_LENGTH) {
    throw new ApiError(400, `Markdown 的内容不能超过 ${MARKDOWN_CONTENT_MAX_LENGTH} 个字符`);
  }
  return { type: 'markdown', title, content };
}

function normalizeBarcodeNode(input: Record<string, unknown>): FormBarcodeLayoutNode {
  if (input.content === undefined || input.content === null) {
    throw new ApiError(400, '条形码的内容不能为空');
  }
  if (typeof input.content !== 'string') {
    throw new ApiError(400, '条形码的内容必须是字符串');
  }
  const content = input.content.trim();
  if (content === '') {
    throw new ApiError(400, '条形码的内容不能为空');
  }
  if (content.length > 80) {
    throw new ApiError(400, '条形码的内容不能超过 80 个字符');
  }
  let format: FormBarcodeFormat = 'CODE128';
  if (input.format !== undefined && input.format !== null && input.format !== '') {
    if (typeof input.format !== 'string' || !(BARCODE_FORMATS as readonly string[]).includes(input.format)) {
      throw new ApiError(400, `不支持的条形码格式「${String(input.format)}」`);
    }
    format = input.format as FormBarcodeFormat;
  }
  return {
    type: 'barcode',
    content,
    format,
    width: readInt(input.width, 2, 1, 4, '条形码的宽度必须为 1-4 的整数'),
    height: readInt(input.height, 60, 20, 200, '条形码的高度必须为 20-200 的整数'),
    showText: normalizeBooleanField(input.showText, true, '条形码', '文字'),
  };
}

function normalizeQrcodeNode(input: Record<string, unknown>): FormQrcodeLayoutNode {
  if (input.content === undefined || input.content === null) {
    throw new ApiError(400, '二维码的内容不能为空');
  }
  if (typeof input.content !== 'string') {
    throw new ApiError(400, '二维码的内容必须是字符串');
  }
  const content = input.content;
  if (content.trim() === '') {
    throw new ApiError(400, '二维码的内容不能为空');
  }
  if (content.length > 1000) {
    throw new ApiError(400, '二维码的内容不能超过 1000 个字符');
  }
  let level: FormQrcodeLevel = 'M';
  if (input.level !== undefined && input.level !== null && input.level !== '') {
    if (typeof input.level !== 'string' || !(QRCODE_LEVELS as readonly string[]).includes(input.level)) {
      throw new ApiError(400, `不支持的二维码纠错等级「${String(input.level)}」`);
    }
    level = input.level as FormQrcodeLevel;
  }
  return {
    type: 'qrcode',
    content,
    size: readInt(input.size, 160, 64, 400, '二维码的尺寸必须为 64-400 的整数'),
    level,
  };
}

/** 媒体地址：未配置（空/缺省）为合法默认态，仅校验已填写地址 */
function readMediaSrc(value: unknown, subject: string): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, `${subject}地址不合法，需为 http(s) 地址或站内路径`);
  }
  const src = value.trim();
  if (src !== '' && !isSafeLinkUrl(src)) {
    throw new ApiError(400, `${subject}地址不合法，需为 http(s) 地址或站内路径`);
  }
  return src;
}

function normalizeAudioNode(input: Record<string, unknown>): FormAudioLayoutNode {
  const title = readNodeText(input.title, '音频', '标题', TITLE_MAX_LENGTH);
  return {
    type: 'audio',
    title,
    src: readMediaSrc(input.src, '音频'),
    autoplay: normalizeBooleanField(input.autoplay, false, '音频', '自动播放'),
    loop: normalizeBooleanField(input.loop, false, '音频', '循环播放'),
  };
}

function normalizeVideoNode(input: Record<string, unknown>): FormVideoLayoutNode {
  const title = readNodeText(input.title, '视频', '标题', TITLE_MAX_LENGTH);
  const src = readMediaSrc(input.src, '视频');
  let poster = '';
  if (input.poster !== undefined && input.poster !== null && input.poster !== '') {
    if (typeof input.poster !== 'string') {
      throw new ApiError(400, '视频封面地址不合法，需为 http(s) 地址、站内路径或 data:image 数据');
    }
    poster = input.poster.trim();
    if (poster !== '' && !isSafeImageUrl(poster)) {
      throw new ApiError(400, '视频封面地址不合法，需为 http(s) 地址、站内路径或 data:image 数据');
    }
  }
  return {
    type: 'video',
    title,
    src,
    poster,
    width: readInt(input.width, 480, 120, 1200, '视频的宽度必须为 120-1200 的整数'),
    height: readInt(input.height, 270, 60, 800, '视频的高度必须为 60-800 的整数'),
    controls: normalizeBooleanField(input.controls, true, '视频', '控件'),
    autoplay: normalizeBooleanField(input.autoplay, false, '视频', '自动播放'),
    muted: normalizeBooleanField(input.muted, false, '视频', '静音'),
    loop: normalizeBooleanField(input.loop, false, '视频', '循环播放'),
  };
}

function normalizeIframeNode(input: Record<string, unknown>): FormIframeLayoutNode {
  const title = readNodeText(input.title, '内嵌页面', '标题', TITLE_MAX_LENGTH);
  if (input.src !== undefined && input.src !== null && typeof input.src !== 'string') {
    throw new ApiError(400, '内嵌页面地址不合法，仅支持 http(s) 地址');
  }
  const src = typeof input.src === 'string' ? input.src.trim() : '';
  if (src !== '') {
    if (src.length > URL_MAX_LENGTH) {
      throw new ApiError(400, `内嵌页面的地址不能超过 ${URL_MAX_LENGTH} 个字符`);
    }
    if (!isSafeHttpUrl(src)) {
      throw new ApiError(400, '内嵌页面地址不合法，仅支持 http(s) 地址');
    }
  }
  return {
    type: 'iframe',
    title,
    src,
    height: readInt(input.height, 360, 80, 1200, '内嵌页面的高度必须为 80-1200 的整数'),
    allowFullscreen: normalizeBooleanField(input.allowFullscreen, false, '内嵌页面', '全屏'),
  };
}

function normalizeDropdownNode(input: Record<string, unknown>): FormDropdownLayoutNode {
  const rawLabel = readNodeText(input.label, '下拉菜单', '按钮文字', 32);
  const label = rawLabel || '下拉菜单';
  let trigger: FormDropdownTrigger = 'click';
  if (input.trigger !== undefined && input.trigger !== null && input.trigger !== '') {
    if (typeof input.trigger !== 'string' || !(DROPDOWN_TRIGGERS as readonly string[]).includes(input.trigger)) {
      throw new ApiError(400, `不支持的触发方式「${String(input.trigger)}」`);
    }
    trigger = input.trigger as FormDropdownTrigger;
  }
  let buttonStyle: FormButtonStyle = 'default';
  if (input.buttonStyle !== undefined && input.buttonStyle !== null && input.buttonStyle !== '') {
    if (typeof input.buttonStyle !== 'string' || !(BUTTON_STYLES as readonly string[]).includes(input.buttonStyle)) {
      throw new ApiError(400, `不支持的按钮样式「${String(input.buttonStyle)}」`);
    }
    buttonStyle = input.buttonStyle as FormButtonStyle;
  }
  const rawItems = input.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ApiError(400, '下拉菜单至少需要一个菜单项');
  }
  if (rawItems.length > 20) {
    throw new ApiError(400, '下拉菜单最多支持 20 个菜单项');
  }
  const items = rawItems.map((rawItem, index) => {
    const subject = `下拉菜单第 ${index + 1} 项`;
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new ApiError(400, `${subject}格式错误`);
    }
    const entry = rawItem as Record<string, unknown>;
    const itemLabel = readNodeText(entry.label, subject, '文字', 32) || '菜单项';
    const value = readNodeText(entry.value, subject, '值', 64);
    let disabled = false;
    if (entry.disabled !== undefined && entry.disabled !== null) {
      if (typeof entry.disabled !== 'boolean') {
        throw new ApiError(400, `${subject}的禁用配置必须为布尔值`);
      }
      disabled = entry.disabled;
    }
    const item: FormDropdownItem = { label: itemLabel, value, disabled };
    const events = parseEventScripts(entry.events, {
      allowed: DROPDOWN_ITEM_EVENT_NAMES,
      subject,
      eventKindLabel: '点击事件',
    });
    if (events) {
      item.events = events;
    }
    return item;
  });
  return { type: 'dropdown', label, trigger, buttonStyle, items };
}

const MAX_CHINESE_AMOUNT = 999_999_999_999.99;
const MAX_DURATION_SECONDS = 315_360_000;

function readSourceField(value: unknown, subject: string, fieldNames: ReadonlySet<string>): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, `${subject}的来源字段必须是字符串`);
  }
  const source = value.trim();
  if (source.length > TITLE_MAX_LENGTH) {
    throw new ApiError(400, `${subject}的来源字段不能超过 ${TITLE_MAX_LENGTH} 个字符`);
  }
  if (source !== '' && !fieldNames.has(source)) {
    throw new ApiError(400, `${subject}引用了不存在的字段「${source}」`);
  }
  return source;
}

function normalizeChineseAmountNode(
  input: Record<string, unknown>,
  fieldNames: ReadonlySet<string>,
): FormChineseAmountLayoutNode {
  const title = readNodeText(input.title, '中文大写金额', '标题', TITLE_MAX_LENGTH);
  const source = readSourceField(input.source, '中文大写金额', fieldNames);
  const rawAmount = input.amount;
  if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount)) {
    throw new ApiError(400, '中文大写金额的金额必须为数字');
  }
  if (Math.abs(rawAmount) > MAX_CHINESE_AMOUNT) {
    throw new ApiError(400, '中文大写金额的金额超出允许范围');
  }
  const amount = Math.round(rawAmount * 100) / 100;
  return { type: 'chineseAmount', title, source, amount: Object.is(amount, -0) ? 0 : amount };
}

function normalizeDurationNode(
  input: Record<string, unknown>,
  fieldNames: ReadonlySet<string>,
): FormDurationLayoutNode {
  const title = readNodeText(input.title, '时长', '标题', TITLE_MAX_LENGTH);
  const source = readSourceField(input.source, '时长', fieldNames);
  const rawSeconds = input.seconds;
  if (
    typeof rawSeconds !== 'number' ||
    !Number.isInteger(rawSeconds) ||
    rawSeconds < 0 ||
    rawSeconds > MAX_DURATION_SECONDS
  ) {
    throw new ApiError(400, `时长的秒数必须为 0-${MAX_DURATION_SECONDS} 的整数`);
  }
  return { type: 'duration', title, source, seconds: rawSeconds };
}

/** 展示类叶子节点规范化：按节点类型分派；非展示叶子节点（布局容器/字段等）返回 null 交由调用方处理 */
export function normalizeDisplayNode(
  type: string,
  input: Record<string, unknown>,
  fieldNames: ReadonlySet<string>,
): FormDisplayLayoutNode | null {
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
    case 'markdown':
      return normalizeMarkdownNode(input);
    case 'barcode':
      return normalizeBarcodeNode(input);
    case 'qrcode':
      return normalizeQrcodeNode(input);
    case 'audio':
      return normalizeAudioNode(input);
    case 'video':
      return normalizeVideoNode(input);
    case 'iframe':
      return normalizeIframeNode(input);
    case 'dropdown':
      return normalizeDropdownNode(input);
    case 'chineseAmount':
      return normalizeChineseAmountNode(input, fieldNames);
    case 'duration':
      return normalizeDurationNode(input, fieldNames);
    default:
      return null;
  }
}
