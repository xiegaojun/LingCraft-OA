import type {
  FormAudioLayoutNode,
  FormAvatarLayoutNode,
  FormBarcodeLayoutNode,
  FormChineseAmountLayoutNode,
  FormDescriptionsLayoutNode,
  FormDisplayLayoutNode,
  FormDropdownItem,
  FormDropdownLayoutNode,
  FormDurationLayoutNode,
  FormIframeLayoutNode,
  FormLinkLayoutNode,
  FormMarkdownLayoutNode,
  FormParagraphLayoutNode,
  FormQrcodeLayoutNode,
  FormStatisticLayoutNode,
  FormTooltipLayoutNode,
  FormVideoLayoutNode,
  FormWatermarkLayoutNode,
} from '@/types/api';

/**
 * 展示/辅助类布局节点的设计器规范化与校验（与 server/app/module/form/lib/display.ts 规则保持一致）：
 * - 设计器规则（props）→ 规范化展示节点（保存/导入/导出）；
 * - 展示节点不建业务列、不入记录入参，绘制由运行时 RuntimeDisplayNode 负责。
 */
export type DisplayNodeKind =
  | 'statistic'
  | 'link'
  | 'tooltip'
  | 'watermark'
  | 'avatar'
  | 'descriptions'
  | 'paragraph'
  | 'markdown'
  | 'barcode'
  | 'qrcode'
  | 'audio'
  | 'video'
  | 'iframe'
  | 'dropdown'
  | 'chineseAmount'
  | 'duration';

/** 展示节点类型 → 设计器拖拽规则名（与 form-schema 的展示节点识别对齐） */
export const DISPLAY_NODE_NAMES: Record<DisplayNodeKind, string> = {
  statistic: 'lcStatistic',
  link: 'lcLink',
  tooltip: 'lcTooltip',
  watermark: 'lcWatermark',
  avatar: 'lcAvatar',
  descriptions: 'lcDescriptions',
  paragraph: 'lcParagraph',
  markdown: 'lcMarkdown',
  barcode: 'lcBarcode',
  qrcode: 'lcQrcode',
  audio: 'lcAudio',
  video: 'lcVideo',
  iframe: 'lcIframe',
  dropdown: 'lcDropdown',
  chineseAmount: 'lcChineseAmount',
  duration: 'lcDuration',
};

export const DISPLAY_NODE_LABELS: Record<DisplayNodeKind, string> = {
  statistic: '统计数值',
  link: '链接',
  tooltip: '文字提示',
  watermark: '水印',
  avatar: '头像',
  descriptions: '描述列表',
  paragraph: '段落',
  markdown: 'Markdown',
  barcode: '条形码',
  qrcode: '二维码',
  audio: '音频',
  video: '视频',
  iframe: '内嵌页面',
  dropdown: '下拉菜单',
  chineseAmount: '中文大写金额',
  duration: '时长',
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

function normalizeMarkdownProps(props: Record<string, unknown>): FormMarkdownLayoutNode {
  const rawContent = props.content;
  const content = typeof rawContent === 'string' ? rawContent : '';
  if (content.trim() === '') {
    throw new Error('Markdown 的内容不能为空');
  }
  if (content.length > 20_000) {
    throw new Error('Markdown 的内容不能超过 20000 个字符');
  }
  return { type: 'markdown', title: readText(props.title), content };
}

function normalizeBarcodeProps(props: Record<string, unknown>): FormBarcodeLayoutNode {
  const content = readText(props.content);
  if (!content) {
    throw new Error('条形码的内容不能为空');
  }
  if (content.length > 80) {
    throw new Error('条形码的内容不能超过 80 个字符');
  }
  const rawFormat = props.format;
  const format = rawFormat === 'CODE39' || rawFormat === 'EAN13' || rawFormat === 'CODE128' ? rawFormat : 'CODE128';
  return {
    type: 'barcode',
    content,
    format,
    width: readInt(props.width, 2, 1, 4, '条形码的宽度必须为 1-4 的整数'),
    height: readInt(props.height, 60, 20, 200, '条形码的高度必须为 20-200 的整数'),
    showText: readBool(props.showText, true),
  };
}

function normalizeQrcodeProps(props: Record<string, unknown>): FormQrcodeLayoutNode {
  const rawContent = props.content;
  const content = typeof rawContent === 'string' ? rawContent : '';
  if (content.trim() === '') {
    throw new Error('二维码的内容不能为空');
  }
  if (content.length > 1000) {
    throw new Error('二维码的内容不能超过 1000 个字符');
  }
  const rawLevel = props.level;
  const level = rawLevel === 'L' || rawLevel === 'Q' || rawLevel === 'H' || rawLevel === 'M' ? rawLevel : 'M';
  return {
    type: 'qrcode',
    content,
    size: readInt(props.size, 160, 64, 400, '二维码的尺寸必须为 64-400 的整数'),
    level,
  };
}

/** 媒体地址：未配置（空地址）为合法默认态，仅校验已填写地址 */
function readMediaSrc(value: unknown, subject: string): string {
  const src = readText(value);
  if (src && !isSafeLinkUrl(src)) {
    throw new Error(`${subject}地址不合法，需为 http(s) 地址或站内路径`);
  }
  return src;
}

function normalizeAudioProps(props: Record<string, unknown>): FormAudioLayoutNode {
  return {
    type: 'audio',
    title: readText(props.title),
    src: readMediaSrc(props.src, '音频'),
    autoplay: readBool(props.autoplay, false),
    loop: readBool(props.loop, false),
  };
}

function normalizeVideoProps(props: Record<string, unknown>): FormVideoLayoutNode {
  const src = readMediaSrc(props.src, '视频');
  const poster = readText(props.poster);
  if (poster && !isSafeImageUrl(poster)) {
    throw new Error('视频封面地址不合法，需为 http(s) 地址、站内路径或 data:image 数据');
  }
  return {
    type: 'video',
    title: readText(props.title),
    src,
    poster,
    width: readInt(props.width, 480, 120, 1200, '视频的宽度必须为 120-1200 的整数'),
    height: readInt(props.height, 270, 60, 800, '视频的高度必须为 60-800 的整数'),
    controls: readBool(props.controls, true),
    autoplay: readBool(props.autoplay, false),
    muted: readBool(props.muted, false),
    loop: readBool(props.loop, false),
  };
}

function normalizeIframeProps(props: Record<string, unknown>): FormIframeLayoutNode {
  const src = readText(props.src);
  if (src && (src.length > URL_MAX_LENGTH || !isSafeHttpUrl(src))) {
    throw new Error('内嵌页面地址不合法，仅支持 http(s) 地址');
  }
  return {
    type: 'iframe',
    title: readText(props.title),
    src,
    height: readInt(props.height, 360, 80, 1200, '内嵌页面的高度必须为 80-1200 的整数'),
    allowFullscreen: readBool(props.allowFullscreen, false),
  };
}

function normalizeDropdownProps(props: Record<string, unknown>): FormDropdownLayoutNode {
  const label = readText(props.label) || '下拉菜单';
  if (label.length > 32) {
    throw new Error('下拉菜单的按钮文字不能超过 32 个字符');
  }
  const rawTrigger = props.trigger;
  const trigger = rawTrigger === 'hover' ? 'hover' : 'click';
  const rawStyle = props.buttonStyle;
  const buttonStyle =
    typeof rawStyle === 'string' && ['default', 'primary', 'success', 'warning', 'danger', 'info'].includes(rawStyle)
      ? (rawStyle as FormDropdownLayoutNode['buttonStyle'])
      : 'default';
  const rawItems = parseJsonProp(props.dropdownItems, '下拉菜单的菜单项', []);
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new Error('下拉菜单至少需要一个菜单项');
  }
  if (rawItems.length > 20) {
    throw new Error('下拉菜单最多支持 20 个菜单项');
  }
  const items: FormDropdownItem[] = rawItems.map((rawItem, index) => {
    const subject = `下拉菜单第 ${index + 1} 项`;
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new Error(`${subject}格式错误`);
    }
    const entry = rawItem as Record<string, unknown>;
    const itemLabel = readText(entry.label) || '菜单项';
    if (itemLabel.length > 32) {
      throw new Error(`${subject}的文字不能超过 32 个字符`);
    }
    const value = readText(entry.value);
    if (value.length > 64) {
      throw new Error(`${subject}的值不能超过 64 个字符`);
    }
    const item: FormDropdownItem = { label: itemLabel, value, disabled: readBool(entry.disabled, false) };
    const rawEvents = entry.events;
    if (rawEvents && typeof rawEvents === 'object' && !Array.isArray(rawEvents)) {
      const events: Record<string, string> = {};
      for (const [name, script] of Object.entries(rawEvents as Record<string, unknown>)) {
        if (name !== 'click') {
          throw new Error(`不支持的点击事件「${name}」`);
        }
        if (typeof script === 'string' && script.trim() !== '') {
          events.click = script.trim();
        }
      }
      if (Object.keys(events).length > 0) {
        item.events = events;
      }
    }
    return item;
  });
  return { type: 'dropdown', label, trigger, buttonStyle, items };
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
    case 'markdown':
      return normalizeMarkdownProps(props);
    case 'barcode':
      return normalizeBarcodeProps(props);
    case 'qrcode':
      return normalizeQrcodeProps(props);
    case 'audio':
      return normalizeAudioProps(props);
    case 'video':
      return normalizeVideoProps(props);
    case 'iframe':
      return normalizeIframeProps(props);
    case 'dropdown':
      return normalizeDropdownProps(props);
    case 'chineseAmount':
      return normalizeChineseAmountProps(props);
    case 'duration':
      return normalizeDurationProps(props);
  }
}

const MAX_CHINESE_AMOUNT = 999_999_999_999.99;
const MAX_DURATION_SECONDS = 315_360_000;

function normalizeChineseAmountProps(props: Record<string, unknown>): FormChineseAmountLayoutNode {
  const source = readText(props.source);
  if (source.length > 64) {
    throw new Error('中文大写金额的来源字段不能超过 64 个字符');
  }
  const raw = props.amount;
  let amount = 0;
  if (raw !== undefined && raw !== null && raw !== '') {
    const parsed = numericValue(raw);
    if (parsed === null) {
      throw new Error('中文大写金额的金额必须为数字');
    }
    amount = parsed;
  }
  if (Math.abs(amount) > MAX_CHINESE_AMOUNT) {
    throw new Error('中文大写金额的金额超出允许范围');
  }
  const rounded = Math.round(amount * 100) / 100;
  return {
    type: 'chineseAmount',
    title: readText(props.title),
    source,
    amount: Object.is(rounded, -0) ? 0 : rounded,
  };
}

function normalizeDurationProps(props: Record<string, unknown>): FormDurationLayoutNode {
  const source = readText(props.source);
  if (source.length > 64) {
    throw new Error('时长的来源字段不能超过 64 个字符');
  }
  const raw = props.seconds;
  let seconds = 0;
  if (raw !== undefined && raw !== null && raw !== '') {
    const parsed = numericValue(raw);
    if (parsed === null || !Number.isInteger(parsed) || parsed < 0 || parsed > MAX_DURATION_SECONDS) {
      throw new Error('时长的秒数必须为 0-315360000 的整数');
    }
    seconds = parsed;
  }
  return { type: 'duration', title: readText(props.title), source, seconds };
}
