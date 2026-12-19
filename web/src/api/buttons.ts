import { request } from './http';
import type {
  ButtonCategory,
  ButtonItem,
  ButtonPosition,
  ButtonType,
  ListPage,
  ListQuery,
  MenuItem,
} from '@/types/api';

export interface ButtonQuery extends ListQuery {
  menuId?: number;
}

export interface ButtonPayload {
  name: string;
  code: string;
  icon?: string;
  category?: ButtonCategory;
  position?: ButtonPosition;
  visible?: boolean;
  type?: ButtonType;
  script?: string | null;
  sort?: number;
}

/** 按钮管理列表（统一分页形状）；可按所属菜单 menuId 筛选，keyword 按名称/权限码/所属菜单名称搜索 */
export function fetchButtons(query: ButtonQuery = {}): Promise<ListPage<ButtonItem>> {
  return request<ListPage<ButtonItem>>({
    url: '/buttons',
    method: 'GET',
    params: query,
  });
}

/** 批量删除按钮（整批原子：任一不可删则整批失败并返回具体原因） */
export function batchDeleteButtons(ids: number[]): Promise<null> {
  return request<null>({
    url: '/buttons/batch-delete',
    method: 'POST',
    data: { ids },
  });
}

/** 按钮管理候选项：全部菜单（无需应用管理权限） */
export function fetchButtonOptions(): Promise<{ menus: MenuItem[] }> {
  return request<{ menus: MenuItem[] }>({
    url: '/buttons/options',
    method: 'GET',
  });
}

/** 按钮目录（表单设计器选择按钮、运行时解析按钮定义用）：全部按钮定义（排除 v1 遗留默认按钮），仅需登录 */
export async function fetchButtonCatalog(): Promise<ButtonItem[]> {
  const data = await request<{ buttons: ButtonItem[] }>({
    url: '/buttons/catalog',
    method: 'GET',
  });
  return data.buttons;
}

/** 新增按钮：名称 + 全系统唯一权限码 */
export function createButton(payload: ButtonPayload): Promise<ButtonItem> {
  return request<ButtonItem>({
    url: '/buttons',
    method: 'POST',
    data: payload,
  });
}

/** 编辑按钮 */
export function updateButton(id: number, payload: Partial<ButtonPayload>): Promise<ButtonItem> {
  return request<ButtonItem>({
    url: `/buttons/${id}`,
    method: 'PUT',
    data: payload,
  });
}

/** 删除按钮 */
export function deleteButton(id: number): Promise<null> {
  return request<null>({
    url: `/buttons/${id}`,
    method: 'DELETE',
  });
}
