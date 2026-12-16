import { request } from './http';
import type { MenuItem } from '@/types/api';

/** 当前用户可见的菜单（桌面图标数据源），默认按菜单排序值升序 */
export function fetchMyMenus(): Promise<MenuItem[]> {
  return request<MenuItem[]>({
    url: '/menus/mine',
    method: 'GET',
  });
}
