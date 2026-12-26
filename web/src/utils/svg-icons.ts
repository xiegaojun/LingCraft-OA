import { SVG_ICON_NAMES } from '../../../server/app/lib/svg-icons';

/**
 * 扁平彩色图标内联注册表（v5 票 #76）。
 * 唯一视觉事实来源：docs/design/v5-samples/icons.html（纯色圆角方砖 + 白色图形、文件类型彩色折角纸）。
 * 造型/色板严格对齐样例：viewBox 48、方砖 rx 11、标准笔画 2.4（小尺寸渐进加粗补偿）、白色图形对比 ≥ 3:1。
 * 色值属图标资产（样例固定色板，非主题语义色），按 CODING_STANDARDS 裸色棘轮在 scripts/css-color-baseline.json 登记。
 * 生成器按渲染像素尺寸 size 选择笔画粗细与简化字形（与样例 swFor/glyph 一致），svg 以 100% 填充容器，尺寸由调用方 CSS 控制。
 */

const WHITE = '#ffffff';
const SOFT = 'rgba(255,255,255,.55)';

/** 精选底板色板 · 10 色（Tailwind 600 level，深浅主题共用） */
const PALETTE: Readonly<Record<string, string>> = {
  cyan: '#0891b2',
  blue: '#2563eb',
  indigo: '#4f46e5',
  violet: '#7c3aed',
  pink: '#db2777',
  red: '#dc2626',
  orange: '#ea580c',
  amber: '#d97706',
  green: '#059669',
  slate: '#475569',
};

/** 14 应用图标键 → 底板色（与样例 apps[].color 一致） */
const APP_COLOR: Readonly<Record<string, string>> = {
  app: 'blue',
  user: 'pink',
  org: 'cyan',
  role: 'red',
  profile: 'violet',
  form: 'amber',
  view: 'green',
  flow: 'violet',
  kanban: 'orange',
  workbench: 'indigo',
  file: 'amber',
  setting: 'slate',
  trash: 'green',
  release: 'orange',
};

/** 应用图标选择器选项（键 + 中文名，顺序对齐样例桌面排列） */
export const SVG_ICON_OPTIONS: ReadonlyArray<{ key: string; name: string }> = [
  { key: 'app', name: '应用管理' },
  { key: 'user', name: '用户管理' },
  { key: 'org', name: '组织架构' },
  { key: 'role', name: '角色管理' },
  { key: 'profile', name: '个人中心' },
  { key: 'form', name: '表单设计' },
  { key: 'view', name: '视图设计' },
  { key: 'flow', name: '流程设计' },
  { key: 'kanban', name: '看板设计' },
  { key: 'workbench', name: '工作台' },
  { key: 'file', name: '文件管理' },
  { key: 'setting', name: '设置' },
  { key: 'trash', name: '回收站' },
  { key: 'release', name: '发布管理' },
];

/** 合法的扁平彩色应用图标键（来自共享白名单，与服务端校验一致） */
export const SVG_ICON_KEYS: readonly string[] = SVG_ICON_NAMES;

/** 是否为合法应用图标键 */
export function isSvgIconKey(key: string): boolean {
  return SVG_ICON_KEYS.includes(key);
}

/** 笔画粗细随渲染尺寸补偿（样例 swFor）：小尺寸加粗以保持清晰 */
function swFor(size: number): number {
  if (size <= 16) return 5.4;
  if (size <= 22) return 4.2;
  if (size <= 24) return 3.8;
  if (size <= 32) return 3.2;
  return 2.4;
}

/** 圆角矩形路径（样例 rr） */
function rr(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
}

/** 圆形路径（样例 circ） */
function circ(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`;
}

/** 白色描边图形组（样例 strokeGroup） */
function strokeGroup(inner: string, sw: number): string {
  return `<g fill="none" stroke="${WHITE}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${inner}</g>`;
}

/** 应用主图形（样例 glyph，含 ≤16px 简化字形与笔画补偿） */
function glyph(id: string, size: number): string {
  const sw = swFor(size);
  const small = size <= 16;
  switch (id) {
    case 'app': {
      const x1 = 10.5;
      const x2 = 26.5;
      const y1 = 10.5;
      const y2 = 26.5;
      const w = 11;
      const r = 3;
      return `<path fill="${WHITE}" d="${rr(x1, y1, w, w, r)}${rr(x2, y1, w, w, r)}${rr(x1, y2, w, w, r)}"/><path fill="${WHITE}" fill-opacity=".55" d="${rr(x2, y2, w, w, r)}"/>`;
    }
    case 'user':
      return strokeGroup(
        `<circle cx="24" cy="15.5" r="5.8"/><path d="M10.5 38c1.5-6.5 6.5-9.5 13.5-9.5s12 3 13.5 9.5"/>`,
        small ? 5.2 : sw,
      );
    case 'org':
      return (
        `<path fill="${WHITE}" d="${rr(18, 9.5, 12, 9, 2.4)}${rr(9, 30, 11.5, 9, 2.4)}${rr(27.5, 30, 11.5, 9, 2.4)}"/>` +
        strokeGroup(`<path d="M24 18.5v5.5M14.75 30v-6h18.5v6"/>`, small ? 4.8 : sw)
      );
    case 'role':
      return strokeGroup(
        `<path d="M24 9.5c3.7 2.5 7.7 3.9 12 4.6v9.4c0 7.2-4.8 12-12 15-7.2-3-12-7.8-12-15v-9.4c4.3-.7 8.3-2.1 12-4.6z"/><path d="M24 20.5v6.5"/>`,
        sw,
      );
    case 'profile':
      return (
        strokeGroup(`<circle cx="24" cy="24" r="14.8"/>`, sw) +
        `<path fill="${WHITE}" d="${circ(24, 18.5, 3.4)}M16.8 32.2c.7-5.2 3.2-7.8 7.2-7.8s6.5 2.6 7.2 7.8z"/>`
      );
    case 'form':
      if (small) {
        return strokeGroup(
          `<path d="M11 8.5h15l7.5 7.5v20.5a3 3 0 0 1-3 3h-19.5a3 3 0 0 1-3-3V11.5a3 3 0 0 1 3-3zM26 8.5v7.5h7.5"/><path d="M18 25.5h12M18 31h8"/>`,
          4.8,
        );
      }
      return strokeGroup(
        `<path d="M14.5 9.5H27l9 9V36.5a2.5 2.5 0 0 1-2.5 2.5h-19a2.5 2.5 0 0 1-2.5-2.5V12a2.5 2.5 0 0 1 2.5-2.5zM27 9.5v9h9"/><path d="M17.5 25h13M17.5 30.5h9"/>`,
        sw,
      );
    case 'view':
      return strokeGroup(
        `<rect x="9" y="11" width="30" height="26" rx="3"/><path d="M9 18.5h30M18 18.5V37"/>`,
        small ? 4.9 : sw,
      );
    case 'flow':
      if (small) {
        return (
          `<path fill="${WHITE}" d="${circ(11.5, 24, 4.4)}${circ(36.5, 24, 4.4)}"/>` +
          strokeGroup(`<path d="M19.5 24h8.5M24.8 20.5l3.8 3.5-3.8 3.5"/>`, 4.0)
        );
      }
      return (
        `<path fill="${WHITE}" d="${circ(12, 24, 5)}${circ(36, 24, 5)}"/>` +
        strokeGroup(`<path d="M20.2 24h7.6M24.8 21l3 3-3 3"/>`, sw)
      );
    case 'kanban':
      return `<path fill="${WHITE}" d="${rr(10, 21, 7, 16, 2.3)}${rr(20.5, 11, 7, 26, 2.3)}${rr(31, 26, 7, 11, 2.3)}"/>`;
    case 'workbench': {
      const tray = `<path d="M13 11.5h22l5 11v12.5a3.5 3.5 0 0 1-3.5 3.5h-25A3.5 3.5 0 0 1 8 35V22.5z"/><path d="M8 22.5h7l2.8 6h12.4l2.8-6H40"/>`;
      if (small) {
        return strokeGroup(
          `<path d="M12 12h24l4 12v10.5a2.5 2.5 0 0 1-2.5 2.5h-27A2.5 2.5 0 0 1 8 34.5V24z"/><path d="M8 24h7.5l2.5 4.5h12l2.5-4.5H40"/>`,
          4.2,
        );
      }
      return `<path fill="${SOFT}" d="${rr(17.5, 13, 13, 10.5, 2)}"/>` + strokeGroup(tray, sw);
    }
    case 'file':
      return strokeGroup(
        `<path d="M11 13h8.5l3.5 4H37a3 3 0 0 1 3 3v12.5a3 3 0 0 1-3 3H11a3 3 0 0 1-3-3V16a3 3 0 0 1 3-3z"/>`,
        sw,
      );
    case 'setting':
      return (
        strokeGroup(`<path d="M10 14h28M10 24h28M10 34h28"/>`, small ? 4.7 : sw) +
        `<path fill="${WHITE}" d="${circ(16.5, 14, small ? 4.3 : 4.1)}${circ(31.5, 24, small ? 4.3 : 4.1)}${circ(20.5, 34, small ? 4.3 : 4.1)}"/>`
      );
    case 'trash': {
      const body = small
        ? `<path d="M10 14h28M13 14l1.4 20.2a3 3 0 0 0 3 2.8h13.2a3 3 0 0 0 3-2.8L35 14"/>`
        : `<path d="M9.5 14h29M19 14v-2.5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2V14M12.5 14l1.5 20.5a3 3 0 0 0 3 2.8h14a3 3 0 0 0 3-2.8L35.5 14"/>`;
      return strokeGroup(`${body}<path d="M20.5 20.5v10M27.5 20.5v10"/>`, small ? 4.8 : sw);
    }
    case 'release':
      return `<path fill="${WHITE}" d="M38.5 9.5L9 20.8l11.2 6.7 4.3 11z"/>`;
    default:
      return '';
  }
}

/**
 * 生成应用图标内联 SVG（样例 appIcon）：纯色圆角方砖 + 白色图形。
 * size 为渲染像素尺寸（决定笔画补偿与简化字形）；svg 以 100% 填充容器，实际尺寸由调用方 CSS 控制。
 * 非法键返回空串（调用方兜底）。
 */
export function appIconSvg(key: string, size: number): string {
  const colorName = APP_COLOR[key];
  if (!colorName) {
    return '';
  }
  const hex = PALETTE[colorName];
  let g = glyph(key, size);
  if (key === 'release' && size > 16) {
    // 纸飞机折痕以底板同色留白呈现，保持图形为纯白色块
    g = `<path fill="${WHITE}" d="M38.5 9.5L9 20.8l11.2 6.7 4.3 11z"/><path fill="none" stroke="${hex}" stroke-width="2.3" stroke-linecap="round" d="M20.6 27.2L38 10.3"/>`;
  }
  return `<svg viewBox="0 0 48 48" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect width="48" height="48" rx="11" fill="${hex}"/>${g}</svg>`;
}

/* ---------- 文件类型图标：纯色折角纸 + 扁平双色文件夹（样例文件族） ---------- */

/** 文件图标种类（与样例 files[].kind 一致） */
export type FileIconKind =
  | 'folder'
  | 'pdf'
  | 'word'
  | 'excel'
  | 'ppt'
  | 'txt'
  | 'image'
  | 'zip'
  | 'code'
  | 'audio'
  | 'video'
  | 'unknown';

const PAPER_BODY = 'M13 6h17l9 9v24a3 3 0 0 1-3 3H13a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z';
const PAPER_FOLD = 'M30 6v9h9z';

/** 文件种类 → 底板色与办公缩写（样例 files[]） */
const FILE_META: Readonly<Record<Exclude<FileIconKind, 'folder'>, { hex: string; abbr?: string }>> = {
  pdf: { hex: '#dc2626', abbr: 'PDF' },
  word: { hex: '#2563eb', abbr: 'DOC' },
  excel: { hex: '#059669', abbr: 'XLS' },
  ppt: { hex: '#ea580c', abbr: 'PPT' },
  txt: { hex: '#475569' },
  image: { hex: '#7c3aed' },
  zip: { hex: '#d97706' },
  code: { hex: '#4f46e5' },
  audio: { hex: '#db2777' },
  video: { hex: '#0891b2' },
  unknown: { hex: '#64748b' },
};

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'svg', 'ico'];
const VIDEO_EXTENSIONS = ['mp4', 'avi', 'mov', 'mkv', 'wmv', 'flv', 'webm'];
const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'];
const ARCHIVE_EXTENSIONS = ['zip', 'rar', '7z', 'tar', 'gz'];
const WORD_EXTENSIONS = ['doc', 'docx'];
const EXCEL_EXTENSIONS = ['xls', 'xlsx', 'csv'];
const PPT_EXTENSIONS = ['ppt', 'pptx'];
const CODE_EXTENSIONS = ['js', 'ts', 'vue', 'jsx', 'tsx', 'json', 'html', 'css', 'xml', 'md', 'yml', 'yaml'];

/**
 * 按 MIME 与扩展名判定文件图标种类（mime 优先，其次扩展名）。
 * 办公四格式（pdf/word/excel/ppt）独立成类；代码从文本类细分；其余归 unknown。
 */
export function fileIconKind(name: string, mime: string): FileIconKind {
  const m = (mime || '').toLowerCase();
  const ext = (name || '').toLowerCase().split('.').pop() ?? '';
  if (m.startsWith('image/') || IMAGE_EXTENSIONS.includes(ext)) return 'image';
  if (m.startsWith('video/') || VIDEO_EXTENSIONS.includes(ext)) return 'video';
  if (m.startsWith('audio/') || AUDIO_EXTENSIONS.includes(ext)) return 'audio';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (WORD_EXTENSIONS.includes(ext) || m.includes('word')) return 'word';
  if (EXCEL_EXTENSIONS.includes(ext) || m.includes('spreadsheet') || m.includes('excel')) return 'excel';
  if (PPT_EXTENSIONS.includes(ext) || m.includes('presentation') || m.includes('powerpoint')) return 'ppt';
  if (ARCHIVE_EXTENSIONS.includes(ext) || m.includes('zip') || m.includes('compressed')) return 'zip';
  if (CODE_EXTENSIONS.includes(ext)) return 'code';
  if (m.startsWith('text/') || ['txt', 'log'].includes(ext)) return 'txt';
  return 'unknown';
}

/** 文件白色图形符号（样例 fileSymbol；办公格式小尺寸退化为纯符号避免小字糊团） */
function fileSymbol(kind: string, strokeW: number): string {
  switch (kind) {
    case 'txt':
      return `<g fill="none" stroke="${WHITE}" stroke-width="${strokeW}" stroke-linecap="round"><path d="M17.5 20.5h13M17.5 25.5h13M17.5 30.5h8.5"/></g>`;
    case 'image':
      return `<circle cx="28.5" cy="19.5" r="2.4" fill="${WHITE}"/><path d="M16.5 29l5.8-7 4.6 5.3 2.5-2.8 3.4 4.5z" fill="${WHITE}"/>`;
    case 'zip':
      return `<g fill="none" stroke="${WHITE}" stroke-width="${strokeW}" stroke-linecap="round"><path d="M24 14.5v15M19.5 16.5h4.5M24 19.5h4.5M19.5 22.5h4.5M24 25.5h4.5"/></g><rect x="20.8" y="28.2" width="6.4" height="6.8" rx="1.8" fill="${WHITE}"/>`;
    case 'code':
      return `<path d="M20.2 20.5L15.5 25l4.7 4.5M27.8 20.5L32.5 25l-4.7 4.5" fill="none" stroke="${WHITE}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round"/>`;
    case 'audio':
      return `<path fill="${WHITE}" d="M21.6 29.4a3 3 0 1 1-2.3-2.9v-11l10-2v10.2a3 3 0 1 1-2.2-2.8v-4.5l-5.5 1.1z"/>`;
    case 'video':
      return `<path fill="${WHITE}" d="M19 17.5l11 6.8-11 6.8z"/>`;
    case 'unknown':
      return `<path d="M21 21.2a3.2 3.2 0 1 1 4.6 2.9c-1.1.5-1.6 1.2-1.6 2.4v.5" fill="none" stroke="${WHITE}" stroke-width="${strokeW + 0.4}" stroke-linecap="round"/><circle cx="24" cy="31" r="1.8" fill="${WHITE}"/>`;
    case 'pdf':
    case 'word':
      return `<g fill="none" stroke="${WHITE}" stroke-width="${strokeW}" stroke-linecap="round"><path d="M17.5 21.5h13M17.5 27.5h9.5"/></g>`;
    case 'excel':
      return `<path fill="${WHITE}" d="M17 18.5h6v5.5h-6zM25 18.5h6v5.5h-6zM17 26.5h6V32h-6zM25 26.5h6V32h-6z"/>`;
    case 'ppt':
      return `<path fill="${WHITE}" d="M17 26h4v6h-4zM22 21h4v11h-4zM27 17h4v15h-4z"/>`;
    default:
      return '';
  }
}

/** 扁平双色文件夹内联 SVG（样例 folder：#d97706 背板 + #f59e0b 前袋） */
export function folderIconSvg(): string {
  const body = `<path d="M8 14a4 4 0 0 1 4-4h8l4 4h12a4 4 0 0 1 4 4v14a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4z" fill="#d97706"/><path d="M8 21h32l-2.5 15a3 3 0 0 1-3 2.5H13.5a3 3 0 0 1-3-2.5z" fill="#f59e0b"/>`;
  return `<svg viewBox="0 0 48 48" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${body}</svg>`;
}

/**
 * 生成文件类型内联 SVG（样例 fileIcon）：纯色折角纸 + rgba(255,255,255,.35) 折角。
 * 办公四格式 ≥32px 用白色三字母缩写，小尺寸退化为图形符号；其余用白色图形符号。
 * size 为渲染像素尺寸（决定笔画粗细与缩写/符号切换）；svg 以 100% 填充容器。
 */
export function fileIconSvg(kind: FileIconKind, size: number): string {
  if (kind === 'folder') {
    return folderIconSvg();
  }
  const meta = FILE_META[kind];
  const strokeW = size < 32 ? (2.05 * 48) / size : (2.8 * 48) / size;
  let mark: string;
  if (meta.abbr && size >= 32) {
    mark = `<text x="24.5" y="27.6" text-anchor="middle" fill="${WHITE}" font-family="Segoe UI, Arial, sans-serif" font-size="8.6" font-weight="800" letter-spacing=".45">${meta.abbr}</text>`;
  } else {
    mark = fileSymbol(kind, strokeW);
  }
  const body = `<path d="${PAPER_BODY}" fill="${meta.hex}"/><path d="${PAPER_FOLD}" fill="rgba(255,255,255,.35)"/>${mark}`;
  return `<svg viewBox="0 0 48 48" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${body}</svg>`;
}