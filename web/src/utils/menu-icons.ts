import * as ElementPlusIcons from '@element-plus/icons-vue';
import type { Component } from 'vue';
import { ELEMENT_ICON_NAMES } from '../../../server/app/lib/element-icons';
import type { MenuIconType } from '@/types/api';

/** Element Plus 图标组件表：仅暴露图标白名单内的组件（与服务端校验共用同一合法名单） */
const ICON_REGISTRY = ElementPlusIcons as unknown as Record<string, Component | undefined>;

/** 菜单图片图标允许的 MIME 类型与大小上限（与服务端 png/jpg/webp ≤2MB 约束一致） */
export const MENU_ICON_IMAGE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const MENU_ICON_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

/** 合法的 Element Plus 图标组件名（按字母序，来自共享白名单） */
export const ELEMENT_ICON_OPTIONS: readonly string[] = ELEMENT_ICON_NAMES.filter(
  (name) => typeof ICON_REGISTRY[name] === 'object' || typeof ICON_REGISTRY[name] === 'function',
);

/** 按图标名取 Element Plus 图标组件；非法名返回 null（前端渲染兜底） */
export function elementIconComponent(name: string): Component | null {
  if (!ELEMENT_ICON_OPTIONS.includes(name)) {
    return null;
  }
  return ICON_REGISTRY[name] ?? null;
}

/** 兼容旧数据：缺失/非法 iconType 一律按 text 处理 */
export function normalizeMenuIconType(value: unknown): MenuIconType {
  return value === 'element' || value === 'svg' || value === 'image' ? value : 'text';
}
