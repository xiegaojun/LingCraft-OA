import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/** 按钮所属：表单一类 / 视图一类 / 流程一类 / 菜单一类 */
export type ButtonCategory = 'form' | 'view' | 'flow' | 'menu';

/** 按钮位置：工具栏 / 行操作 / 表单底部 / 表单内联 / 流程动作 */
export type ButtonPosition = 'toolbar' | 'row' | 'formFooter' | 'formInline' | 'flowAction';

/** 按钮类型：标准（系统预置语义动作）/ 自定义（执行配置的 JS 脚本） */
export type ButtonType = 'standard' | 'custom';

export interface StandardButtonDef {
  /** 语义动作键（add/edit/submit…），用于映射 v1 默认按钮与权限码 */
  action: string;
  /** 目录权限码（全系统唯一，`action:<动作键>`） */
  code: string;
  name: string;
  icon: string;
  category: ButtonCategory;
  position: ButtonPosition;
  sort: number;
}

/**
 * 标准按钮常量（ADR-0011：新增/编辑/删除/查看/导入/导出/导入模板/保存/保存草稿/提交/同意/驳回/转交/撤回/重新提交/批量删除）。
 * v3 起标准按钮为代码定义，不再作为可管理目录实体；兼容期仍按 code 幂等种子到 sys_button 供旧按钮目录/业务菜单默认按钮复用。
 */
export const STANDARD_BUTTONS: readonly StandardButtonDef[] = [
  { action: 'add', code: 'action:add', name: '新增', icon: 'Plus', category: 'view', position: 'toolbar', sort: 10 },
  { action: 'edit', code: 'action:edit', name: '编辑', icon: 'Edit', category: 'view', position: 'row', sort: 20 },
  {
    action: 'delete',
    code: 'action:delete',
    name: '删除',
    icon: 'Delete',
    category: 'view',
    position: 'row',
    sort: 30,
  },
  { action: 'view', code: 'action:view', name: '查看', icon: 'View', category: 'view', position: 'row', sort: 40 },
  {
    action: 'import',
    code: 'action:import',
    name: '导入',
    icon: 'Upload',
    category: 'view',
    position: 'toolbar',
    sort: 60,
  },
  {
    action: 'export',
    code: 'action:export',
    name: '导出',
    icon: 'Download',
    category: 'view',
    position: 'toolbar',
    sort: 70,
  },
  {
    action: 'importTemplate',
    code: 'action:importTemplate',
    name: '导入模板',
    icon: 'Document',
    category: 'view',
    position: 'toolbar',
    sort: 80,
  },
  {
    action: 'save',
    code: 'action:save',
    name: '保存',
    icon: 'Check',
    category: 'form',
    position: 'formFooter',
    sort: 90,
  },
  {
    action: 'saveDraft',
    code: 'action:saveDraft',
    name: '保存草稿',
    icon: 'DocumentAdd',
    category: 'form',
    position: 'formFooter',
    sort: 100,
  },
  {
    action: 'submit',
    code: 'action:submit',
    name: '提交',
    icon: 'Promotion',
    category: 'form',
    position: 'formFooter',
    sort: 110,
  },
  {
    action: 'approve',
    code: 'action:approve',
    name: '同意',
    icon: 'CircleCheck',
    category: 'flow',
    position: 'flowAction',
    sort: 120,
  },
  {
    action: 'reject',
    code: 'action:reject',
    name: '驳回',
    icon: 'CircleClose',
    category: 'flow',
    position: 'flowAction',
    sort: 130,
  },
  {
    action: 'transfer',
    code: 'action:transfer',
    name: '转交',
    icon: 'Switch',
    category: 'flow',
    position: 'flowAction',
    sort: 140,
  },
  {
    action: 'withdraw',
    code: 'action:withdraw',
    name: '撤回',
    icon: 'RefreshLeft',
    category: 'flow',
    position: 'flowAction',
    sort: 150,
  },
  {
    action: 'resubmit',
    code: 'action:resubmit',
    name: '重新提交',
    icon: 'RefreshRight',
    category: 'flow',
    position: 'flowAction',
    sort: 160,
  },
  {
    action: 'batchDelete',
    code: 'action:batchDelete',
    name: '批量删除',
    icon: 'DeleteFilled',
    category: 'view',
    position: 'toolbar',
    sort: 170,
  },
];

/** 菜单默认按钮配置（按钮配置）：视图菜单默认带入 新增/编辑/删除/查看；表单菜单默认带入 提交/保存/保存草稿 */
export const MENU_DEFAULT_BUTTON_ACTIONS: Readonly<Record<'form' | 'view', readonly string[]>> = {
  view: ['add', 'edit', 'delete', 'view'],
  form: ['submit', 'save', 'saveDraft'],
};

/**
 * 按钮定义（GLOSSARY: 全局按钮目录中的按钮定义，含内置与自建；权限码全系统唯一）。
 * 本表为元数据表，启动时由 Leoric 自动建表；旧库由启动钩子幂等补齐新列。
 *
 * 兼容字段说明：menuId/isDefault 为 v1 菜单内按钮模型的遗留列（旧库迁移保留、旧接口兼容返回），
 * v2 新模型通过 sys_menu_button 配置表把按钮定义挂到菜单/表单/视图/流程。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_button' })
export class SysButton extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  /** 遗留 v1 所属菜单 id（全局目录按钮为 null；保留以兼容 v1 按钮及其授权） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare menuId: bigint | null;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  /** 权限码：全系统唯一，自定义按钮按 `<模块>:<动作>` 形式 */
  @Attribute(DataTypes.STRING(128), { allowNull: false, unique: true })
  declare code: string;

  /** 遗留 v1 默认按钮标记（旧接口兼容返回；内置保护以 builtin 为准） */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare isDefault: boolean;

  /** 按钮图标（Element Plus 图标名，空串表示无图标） */
  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare icon: string;

  /** 所属（form/view/flow/menu） */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare category: ButtonCategory;

  /** 按钮位置（toolbar/row/formFooter/formInline/flowAction） */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare position: ButtonPosition;

  /** 是否显示 */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare visible: boolean;

  /** 按钮类型：standard（标准）/ custom（自定义） */
  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare type: ButtonType;

  /** 内置标记：内置按钮不可删除，仅可改名/图标/是否显示/位置 */
  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare builtin: boolean;

  /** 自定义按钮执行脚本（仅 custom 可填，JS 源码） */
  @Attribute(DataTypes.TEXT, { allowNull: true })
  declare script: string | null;

  /** 排序值（升序） */
  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare sort: number;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}

/** 按钮定义（API 返回项）：含目录新字段与 v1 兼容字段 */
export interface ButtonItem {
  id: number;
  /** v1 兼容字段：遗留菜单内按钮的所属菜单 id（全局目录按钮为 null） */
  menuId: number | null;
  /** v1 兼容字段：所属菜单名称（全局目录按钮为空串） */
  menuName: string;
  name: string;
  code: string;
  /** v1 兼容字段：遗留默认按钮标记（内置保护以 builtin 为准） */
  isDefault: boolean;
  icon: string;
  category: ButtonCategory;
  position: ButtonPosition;
  visible: boolean;
  type: ButtonType;
  builtin: boolean;
  script: string | null;
  sort: number;
}

/** 把按钮模型转换为 API 返回项（ButtonService 与 MenuService 的按钮目录共用） */
export function buildButtonItem(button: SysButton, menuName = ''): ButtonItem {
  const category = (['form', 'view', 'flow', 'menu'] as readonly string[]).includes(button.category)
    ? (button.category as ButtonCategory)
    : 'menu';
  const position = (['toolbar', 'row', 'formFooter', 'formInline', 'flowAction'] as readonly string[]).includes(
    button.position,
  )
    ? (button.position as ButtonPosition)
    : 'toolbar';
  return {
    id: Number(button.id),
    menuId: button.menuId === null || button.menuId === undefined ? null : Number(button.menuId),
    menuName,
    name: button.name,
    code: button.code,
    isDefault: Boolean(button.isDefault),
    icon: button.icon ?? '',
    category,
    position,
    visible: button.visible === undefined || button.visible === null ? true : Boolean(button.visible),
    type: button.type === 'standard' ? 'standard' : 'custom',
    builtin: Boolean(button.builtin) || Boolean(button.isDefault),
    script: button.script ?? null,
    sort: Number(button.sort ?? 0),
  };
}
