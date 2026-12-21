import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isInlineCustomButtonCode } from '../../../lib/button_codes.ts';
import { paginate, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { isBuiltinAppOnlyButtonDef } from '../../perm/lib/fixed_buttons.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { buildButtonItem, SysButton, type ButtonItem } from '../model/SysButton.ts';

export type { ButtonItem };

function parseMenuId(value: unknown): number {
  const menuId = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof menuId !== 'number' || !Number.isInteger(menuId) || menuId <= 0) {
    throw new ApiError(400, '请选择所属菜单');
  }
  return menuId;
}

/**
 * 旧按钮目录只读查询（v3 移除按钮管理应用与全局按钮目录管理入口后保留的兼容读取）：
 * 旧 sys_button 数据继续供表单/视图旧按钮配置解析、历史角色授权映射与运行时使用，不再支持新增/编辑/删除。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ButtonService {
  @Inject()
  private readonly SysButton: typeof SysButton;

  @Inject()
  private readonly SysMenu: typeof SysMenu;

  /**
   * 旧按钮目录列表（统一分页形状，按 id 升序）：可按所属菜单筛选（`menuId`，v1 兼容）；
   * `keyword` 按按钮名称/权限码/所属菜单名称模糊搜索（忽略大小写与首尾空白）；未传分页参数按默认分页返回。
   */
  async listButtons(query: ListQuery, menuIdRaw?: unknown): Promise<ListPage<ButtonItem>> {
    const buttons = await this.listAllButtons(menuIdRaw);
    const keyword = query.keyword.toLowerCase();
    const filtered = keyword
      ? buttons.filter((button) =>
          [button.name, button.code, button.menuName].some((field) => field.toLowerCase().includes(keyword)),
        )
      : buttons;
    return paginate(filtered, query);
  }

  /** 全部按钮（按 id 升序，可按所属菜单筛选；供角色授权候选项与只读目录列表使用，排除内置应用专属按钮定义） */
  async listAllButtons(menuIdRaw?: unknown): Promise<ButtonItem[]> {
    let buttons: SysButton[];
    if (menuIdRaw === undefined || menuIdRaw === '') {
      buttons = await this.SysButton.find().order('id', 'asc');
    } else {
      const menuId = parseMenuId(menuIdRaw);
      buttons = await this.SysButton.find({ menuId }).order('id', 'asc');
    }
    const menus = await this.SysMenu.find();
    const menuNames = new Map(menus.map((menu) => [Number(menu.id), menu.name]));
    return buttons
      .filter((button) => !isBuiltinAppOnlyButtonDef(button) && !isInlineCustomButtonCode(button.code))
      .map((button) =>
        this.toButtonItem(button, button.menuId === null ? '' : (menuNames.get(Number(button.menuId)) ?? '')),
      );
  }

  /**
   * 旧按钮目录（表单设计器选择按钮、运行时解析按钮定义用）：全部按钮定义（排除 v1 遗留默认按钮与内置应用专属按钮），
   * 按排序值升序（同值按 id 升序）。
   */
  async listCatalogButtons(): Promise<ButtonItem[]> {
    const buttons = await this.SysButton.find().order('sort', 'asc').order('id', 'asc');
    const menus = await this.SysMenu.find();
    const menuNames = new Map(menus.map((menu) => [Number(menu.id), menu.name]));
    return buttons
      .filter(
        (button) =>
          !(button.isDefault && button.menuId !== null) &&
          !isBuiltinAppOnlyButtonDef(button) &&
          !isInlineCustomButtonCode(button.code),
      )
      .map((button) =>
        this.toButtonItem(button, button.menuId === null ? '' : (menuNames.get(Number(button.menuId)) ?? '')),
      );
  }

  private toButtonItem(button: SysButton, menuName: string): ButtonItem {
    return buildButtonItem(button, menuName);
  }
}
