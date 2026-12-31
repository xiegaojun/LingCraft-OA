import {
  STANDARD_BUTTONS,
  type ButtonCategory,
  type ButtonPosition,
  type SysButton,
} from '../../button/model/SysButton.ts';

/** 内置应用稳定 code（与 BUILTIN_MENUS / 回收站 #55 约定的内置菜单 code 一致） */
export type BuiltinAppMenuCode =
  | 'app-manage'
  | 'user-manage'
  | 'org-manage'
  | 'role-manage'
  | 'form-design'
  | 'view-design'
  | 'flow-design'
  | 'dashboard-design'
  | 'file-manage'
  | 'recycle-bin'
  | 'release-manage'
  | 'profile';

/** 内置应用固定按钮动作键（有效权限码 `menu:<menuId>:<动作键>`） */
export type BuiltinAppButtonAction =
  | 'add'
  | 'edit'
  | 'delete'
  | 'resetPassword'
  | 'toggleStatus'
  | 'user'
  | 'upload'
  | 'createFolder'
  | 'rename'
  | 'move'
  | 'restoreBusiness'
  | 'purgeBusiness'
  | 'restoreBuiltin'
  | 'purgeBuiltin'
  | 'saveProfile'
  | 'changePassword'
  | 'publish'
  | 'switchVersion'
  | 'deleteVersion'
  | 'manageSsl'
  | 'configServer'
  | 'syncData';

/** 内置应用固定按钮（代码定义，启动时幂等同步为菜单按钮配置，不可增删改） */
export interface BuiltinAppFixedButton {
  action: BuiltinAppButtonAction;
  name: string;
  icon: string;
}

export interface BuiltinAppFixedButtonCatalog {
  menuCode: BuiltinAppMenuCode;
  name: string;
  buttons: readonly BuiltinAppFixedButton[];
  /**
   * 升级首次同步生成固定按钮配置时是否自动授予已有该应用菜单权限的角色（默认 true，升级不缩小权限）。
   * 回收站拆分按钮（ADR-0019）按旧 restore/purge 授权精确迁移为业务数据两枚，不自动授予内置应用两枚。
   */
  autoGrantOnCreate?: boolean;
}

/**
 * 内置应用固定按钮目录（ADR-0011 / Issue #47）：
 * - 应用管理、用户管理、组织架构、角色管理、表单/视图/流程/看板设计、文件管理、回收站、个人中心各有固定按钮；
 * - 设置与工作台无按钮（工作台按钮由流程连线决定）；
 * - 回收站菜单由 #55 创建，目录先登记（菜单缺失时同步跳过）。
 */
export const BUILTIN_APP_BUTTONS: readonly BuiltinAppFixedButtonCatalog[] = [
  {
    menuCode: 'app-manage',
    name: '应用管理',
    buttons: [
      { action: 'add', name: '新增', icon: 'Plus' },
      { action: 'edit', name: '编辑', icon: 'Edit' },
      { action: 'delete', name: '删除', icon: 'Delete' },
    ],
  },
  {
    menuCode: 'user-manage',
    name: '用户管理',
    buttons: [
      { action: 'add', name: '新增', icon: 'Plus' },
      { action: 'edit', name: '编辑', icon: 'Edit' },
      { action: 'delete', name: '删除', icon: 'Delete' },
      { action: 'resetPassword', name: '重置密码', icon: 'Key' },
      { action: 'toggleStatus', name: '启用停用', icon: 'SwitchButton' },
    ],
  },
  {
    menuCode: 'org-manage',
    name: '组织架构',
    buttons: [
      { action: 'add', name: '新增', icon: 'Plus' },
      { action: 'edit', name: '编辑', icon: 'Edit' },
      { action: 'delete', name: '删除', icon: 'Delete' },
      { action: 'user', name: '用户', icon: 'User' },
    ],
  },
  {
    menuCode: 'role-manage',
    name: '角色管理',
    buttons: [
      { action: 'add', name: '新增', icon: 'Plus' },
      { action: 'edit', name: '编辑', icon: 'Edit' },
      { action: 'delete', name: '删除', icon: 'Delete' },
    ],
  },
  {
    menuCode: 'form-design',
    name: '表单设计',
    buttons: [
      { action: 'add', name: '新增', icon: 'Plus' },
      { action: 'edit', name: '编辑', icon: 'Edit' },
      { action: 'delete', name: '删除', icon: 'Delete' },
    ],
  },
  {
    menuCode: 'view-design',
    name: '视图设计',
    buttons: [
      { action: 'add', name: '新增', icon: 'Plus' },
      { action: 'edit', name: '编辑', icon: 'Edit' },
      { action: 'delete', name: '删除', icon: 'Delete' },
    ],
  },
  {
    menuCode: 'flow-design',
    name: '流程设计',
    buttons: [
      { action: 'add', name: '新增', icon: 'Plus' },
      { action: 'edit', name: '编辑', icon: 'Edit' },
      { action: 'delete', name: '删除', icon: 'Delete' },
    ],
  },
  {
    menuCode: 'dashboard-design',
    name: '看板设计',
    buttons: [
      { action: 'add', name: '新增', icon: 'Plus' },
      { action: 'edit', name: '编辑', icon: 'Edit' },
      { action: 'delete', name: '删除', icon: 'Delete' },
    ],
  },
  {
    menuCode: 'file-manage',
    name: '文件管理',
    buttons: [
      { action: 'upload', name: '上传', icon: 'Upload' },
      { action: 'createFolder', name: '新建文件夹', icon: 'FolderAdd' },
      { action: 'rename', name: '重命名', icon: 'EditPen' },
      { action: 'move', name: '移动', icon: 'Rank' },
      { action: 'delete', name: '删除', icon: 'Delete' },
    ],
  },
  {
    menuCode: 'recycle-bin',
    name: '回收站',
    autoGrantOnCreate: false,
    buttons: [
      { action: 'restoreBusiness', name: '恢复（业务数据）', icon: 'RefreshLeft' },
      { action: 'purgeBusiness', name: '彻底删除（业务数据）', icon: 'DeleteFilled' },
      { action: 'restoreBuiltin', name: '恢复（内置应用数据）', icon: 'RefreshLeft' },
      { action: 'purgeBuiltin', name: '彻底删除（内置应用数据）', icon: 'DeleteFilled' },
    ],
  },
  {
    menuCode: 'release-manage',
    name: '发布管理',
    buttons: [
      { action: 'publish', name: '发布', icon: 'Promotion' },
      { action: 'switchVersion', name: '版本切换', icon: 'RefreshLeft' },
      { action: 'deleteVersion', name: '物理删除', icon: 'DeleteFilled' },
      { action: 'manageSsl', name: 'SSL 配置', icon: 'Lock' },
      { action: 'configServer', name: '服务器配置', icon: 'Setting' },
      { action: 'syncData', name: '同步环境数据', icon: 'Download' },
    ],
  },
  {
    menuCode: 'profile',
    name: '个人中心',
    buttons: [
      { action: 'saveProfile', name: '保存资料', icon: 'DocumentChecked' },
      { action: 'changePassword', name: '修改密码', icon: 'Lock' },
    ],
  },
];

const STANDARD_ACTIONS = new Set(STANDARD_BUTTONS.map((button) => button.action));

/** 内置应用固定按钮的按钮定义（独有于 16 个标准按钮之外的动作）：code `app:<动作键>`，启动种子到 sys_button */
export interface BuiltinAppButtonDef {
  action: BuiltinAppButtonAction;
  code: string;
  name: string;
  icon: string;
  category: ButtonCategory;
  position: ButtonPosition;
  sort: number;
}

export const BUILTIN_APP_ONLY_BUTTON_DEFS: readonly BuiltinAppButtonDef[] = (() => {
  const seen = new Set<string>();
  const defs: BuiltinAppButtonDef[] = [];
  let sort = 180;
  for (const app of BUILTIN_APP_BUTTONS) {
    for (const button of app.buttons) {
      if (STANDARD_ACTIONS.has(button.action) || seen.has(button.action)) {
        continue;
      }
      seen.add(button.action);
      defs.push({
        action: button.action,
        code: `app:${button.action}`,
        name: button.name,
        icon: button.icon,
        category: 'menu',
        position: 'toolbar',
        sort,
      });
      sort += 10;
    }
  }
  return defs;
})();

/** 内置应用固定按钮目录（按菜单 code 查找）；非固定按钮应用（设置/工作台/业务菜单）返回 null */
export function getBuiltinAppFixedButtons(
  menuCode: string | null | undefined,
): readonly BuiltinAppFixedButton[] | null {
  if (!menuCode) {
    return null;
  }
  const app = BUILTIN_APP_BUTTONS.find((item) => item.menuCode === menuCode);
  return app ? app.buttons : null;
}

/** 该内置菜单是否拥有代码定义的固定按钮（不可增删改） */
export function hasBuiltinAppFixedButtons(menuCode: string | null | undefined): boolean {
  const buttons = getBuiltinAppFixedButtons(menuCode);
  return buttons !== null && buttons.length > 0;
}

/** 是否为内置应用固定按钮的独有按钮定义（`app:<动作键>`，不出现在旧按钮目录/菜单按钮候选接口中） */
export function isBuiltinAppOnlyButtonDef(button: Pick<SysButton, 'type' | 'code'>): boolean {
  return button.type === 'standard' && /^app:[A-Za-z0-9_-]+$/.test(button.code);
}
