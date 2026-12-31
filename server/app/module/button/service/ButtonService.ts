import { AccessLevel, Inject, SingletonProto } from 'egg';
import { isInlineCustomButtonCode } from '../../../lib/button_codes.ts';
import { isBuiltinAppOnlyButtonDef } from '../../perm/lib/fixed_buttons.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { buildButtonItem, SysButton, type ButtonItem } from '../model/SysButton.ts';

export type { ButtonItem };

/**
 * 按钮定义只读查询（v3 按钮与权限模型：标准按钮为代码常量定义，按 code 幂等种子到 sys_button；
 * 旧 v1 默认按钮、未清理的旧自定义按钮、内联自定义按钮内部定义行也存放在同一张表，供授权管线与旧数据解析）。
 * 旧按钮管理接口（列表/新增/编辑/删除/候选项）已移除；本服务仅提供只读的按钮定义目录。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ButtonService {
  @Inject()
  private readonly SysButton: typeof SysButton;

  @Inject()
  private readonly SysMenu: typeof SysMenu;

  /**
   * 按钮定义目录（表单/视图设计与运行时解析按钮定义用）：按排序值升序（同值按 id 升序）。
   * - 包含：内置标准按钮定义（`action:<动作键>`）、旧 v1 菜单默认按钮（`menu:<menuId>:<action>`）、
   *   尚未清理的旧自定义按钮定义；
   * - 排除：内置应用专属按钮定义（`app:<动作键>`，不参与通用目录）与内联自定义按钮内部定义行
   *   （`custom:view:<viewId>:<key>` / `custom:form:<formId>:<key>`，随宿主保存维护、由角色授权树聚合）。
   */
  async listButtonDefinitions(): Promise<ButtonItem[]> {
    const buttons = await this.SysButton.find().order('sort', 'asc').order('id', 'asc');
    const menus = await this.SysMenu.find();
    const menuNames = new Map(menus.map((menu) => [Number(menu.id), menu.name]));
    return buttons
      .filter((button) => !isBuiltinAppOnlyButtonDef(button) && !isInlineCustomButtonCode(button.code))
      .map((button) =>
        this.toButtonItem(button, button.menuId === null ? '' : (menuNames.get(Number(button.menuId)) ?? '')),
      );
  }

  private toButtonItem(button: SysButton, menuName: string): ButtonItem {
    return buildButtonItem(button, menuName);
  }
}
