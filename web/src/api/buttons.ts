import { request } from './http';
import type { ButtonItem } from '@/types/api';

/** 按钮定义只读目录（表单/视图设计与运行时解析标准按钮与兼容旧按钮定义用）：排除内置应用专属定义与内联自定义内部定义行，仅需登录 */
export async function fetchButtonDefinitions(): Promise<ButtonItem[]> {
  const data = await request<{ buttons: ButtonItem[] }>({
    url: '/buttons/catalog',
    method: 'GET',
  });
  return data.buttons;
}
