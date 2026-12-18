import { request } from './http';
import type {
  ButtonItem,
  DashboardOption,
  FileItem,
  FormOption,
  ListPage,
  ListQuery,
  MenuButtonConfigInput,
  MenuButtonConfigItem,
  MenuContentType,
  MenuIconType,
  MenuItem,
  ViewOption,
} from '@/types/api';

/** 当前用户可见的菜单（桌面图标数据源），默认按菜单排序值升序 */
export function fetchMyMenus(): Promise<MenuItem[]> {
  return request<MenuItem[]>({
    url: '/menus/mine',
    method: 'GET',
  });
}

/** 菜单管理列表（统一分页形状）；keyword 按名称或内置 code 搜索 */
export function fetchMenus(query: ListQuery = {}): Promise<ListPage<MenuItem>> {
  return request<ListPage<MenuItem>>({
    url: '/menus',
    method: 'GET',
    params: query,
  });
}

/** 批量删除菜单（整批原子：任一不可删则整批失败并返回具体原因） */
export function batchDeleteMenus(ids: number[]): Promise<null> {
  return request<null>({
    url: '/menus/batch-delete',
    method: 'POST',
    data: { ids },
  });
}

/** 应用管理候选项：未删除的表单、视图与看板列表（新建表单/视图/看板类菜单选择目标，无需设计权限） */
export function fetchMenuOptions(): Promise<{
  forms: FormOption[];
  views: ViewOption[];
  dashboards: DashboardOption[];
}> {
  return request<{ forms: FormOption[]; views: ViewOption[]; dashboards: DashboardOption[] }>({
    url: '/menus/options',
    method: 'GET',
  });
}

export interface MenuPayload {
  name: string;
  icon: string;
  iconType: MenuIconType;
  sort: number;
  contentType: MenuContentType;
  /** 外链为 http(s) URL；表单/视图/看板分别为目标表单/视图/看板 id 的字符串 */
  target: string | null;
  /** 菜单按钮配置：传入时整体替换/持久化；新建未传时按内容类型带入默认按钮 */
  buttonConfigs?: MenuButtonConfigInput[];
}

/** 按钮目录（菜单按钮配置弹窗多选候选项）：全部按钮定义（排除 v1 遗留默认按钮） */
export function fetchMenuButtonCatalog(): Promise<{ buttons: ButtonItem[] }> {
  return request<{ buttons: ButtonItem[] }>({
    url: '/menus/button-catalog',
    method: 'GET',
  });
}

/** 菜单的按钮配置列表（按排序值升序） */
export function fetchMenuButtonConfigs(menuId: number): Promise<{ configs: MenuButtonConfigItem[] }> {
  return request<{ configs: MenuButtonConfigItem[] }>({
    url: `/menus/${menuId}/button-configs`,
    method: 'GET',
  });
}

/** 上传菜单图片图标：复用文件域上传（source=system 日期归档；purpose=menu-icon 仅接受 png/jpg/webp ≤2MB） */
export function uploadMenuIcon(file: File): Promise<FileItem[]> {
  const data = new FormData();
  data.append('source', 'system');
  data.append('purpose', 'menu-icon');
  data.append('files', file, file.name);
  return request<FileItem[]>({
    url: '/files/upload',
    method: 'POST',
    data,
    timeout: 120000,
  });
}

/** 新建菜单（支持外链、表单、视图与看板内容类型） */
export function createMenu(payload: MenuPayload): Promise<MenuItem> {
  return request<MenuItem>({
    url: '/menus',
    method: 'POST',
    data: payload,
  });
}

/** 编辑菜单（内置菜单仅可修改名称/图标/排序） */
export function updateMenu(id: number, payload: Partial<MenuPayload>): Promise<MenuItem> {
  return request<MenuItem>({
    url: `/menus/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 删除菜单（内置菜单不可删除；同时清理其按钮） */
export function deleteMenu(id: number): Promise<null> {
  return request<null>({
    url: `/menus/${id}`,
    method: 'DELETE',
  });
}
