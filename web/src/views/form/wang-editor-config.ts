import DOMPurify from 'dompurify';
import type WangEditor from 'wangeditor';
import { uploadFormFieldFile } from '@/api/forms';

/**
 * 富文本共用配置（#144 / ADR-0031）：设计态 fcEditor 与运行时共用同一 wangEditor v4 实例配置，
 * 默认菜单、输出 HTML 与图片上传口径完全一致；图片统一经平台 `POST /api/files/upload`（source=business，带 Bearer 令牌）。
 */

/** 覆盖 wangEditor v4 默认菜单输出的 HTML 标签（不含 svg/math/script/iframe/form 等危险标签） */
const RICH_TEXT_ALLOWED_TAGS = [
  'p',
  'div',
  'span',
  'br',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'strike',
  'del',
  'ins',
  'sub',
  'sup',
  'small',
  'big',
  'blockquote',
  'pre',
  'code',
  'hr',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'colgroup',
  'col',
  'caption',
  'img',
  'a',
  'video',
  'source',
  'figure',
  'figcaption',
  'section',
  'article',
];

/** 覆盖字号/颜色/字体/对齐等 style、表格合并与图片/链接属性 */
const RICH_TEXT_ALLOWED_ATTR = [
  'style',
  'class',
  'id',
  'title',
  'alt',
  'src',
  'srcset',
  'sizes',
  'width',
  'height',
  'href',
  'target',
  'rel',
  'colspan',
  'rowspan',
  'align',
  'valign',
  'border',
  'cellpadding',
  'cellspacing',
  'bgcolor',
  'controls',
  'start',
  'type',
  'value',
];

/** 富文本回显/编辑前清洗：保留 wangEditor 正常格式，移除脚本、事件属性与危险协议 */
export function sanitizeRichTextHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: RICH_TEXT_ALLOWED_TAGS,
    ALLOWED_ATTR: RICH_TEXT_ALLOWED_ATTR,
    ALLOW_DATA_ATTR: true,
    ALLOW_ARIA_ATTR: true,
  });
}

/** 设计态与运行时统一的 wangEditor v4 配置（默认菜单不裁剪，图片走平台文件域） */
export function configureRichTextEditor(editor: WangEditor): void {
  editor.config.zIndex = 1100;
  editor.config.focus = false;
  editor.config.customUploadImg = async (files: FileList | File[], insertImgFn: (src: string) => void) => {
    for (const file of Array.from(files)) {
      try {
        const uploaded = await uploadFormFieldFile(file);
        for (const item of uploaded) {
          if (item.url) insertImgFn(item.url);
        }
      } catch (error) {
        editor.config.customAlert(error instanceof Error ? error.message : '图片上传失败', 'error');
      }
    }
  };
}
