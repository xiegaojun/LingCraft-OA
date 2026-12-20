import { request } from './http';
import type { ButtonItem } from '@/types/api';

/** 旧按钮目录（表单设计器选择按钮、运行时解析按钮定义用）：全部按钮定义（排除 v1 遗留默认按钮与内置应用专属按钮），仅需登录 */
export async function fetchButtonCatalog(): Promise<ButtonItem[]> {
  const data = await request<{ buttons: ButtonItem[] }>({
    url: '/buttons/catalog',
    method: 'GET',
  });
  return data.buttons;
}
