export interface ApiEnvelope<T = unknown> {
  code: number;
  message: string;
  data: T;
}

export interface UserInfo {
  id: number;
  username: string;
  name: string;
  isSuperAdmin: boolean;
}

export interface LoginResult {
  token: string;
  expiresIn: number;
  user: UserInfo;
}

export type MenuContentType = 'builtin' | 'external' | 'form' | 'view' | 'dashboard';

/** 菜单（GLOSSARY: 桌面上的一个应用图标，是用户打开功能的入口） */
export interface MenuItem {
  id: number;
  name: string;
  icon: string;
  sort: number;
  contentType: MenuContentType;
  target: string | null;
  /** 目标名称：表单类型菜单为目标表单名称，其余为 null */
  targetName: string | null;
  code: string | null;
  isBuiltin: boolean;
}

/** 按钮（GLOSSARY: 挂在某个菜单下的操作权限点，拥有名称与全系统唯一的权限码） */
export interface ButtonItem {
  id: number;
  menuId: number;
  menuName: string;
  name: string;
  code: string;
  isDefault: boolean;
}

export type UserStatus = 'enabled' | 'disabled';

/** 部门（GLOSSARY: 组织架构树中的一个节点） */
export interface DeptItem {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  leaderId: number | null;
  leaderName: string | null;
  /** 直属该部门的用户数（不含子部门） */
  userCount: number;
}

/** 部门树节点：children 为下级部门（按排序值升序） */
export interface DeptTreeNode extends DeptItem {
  children: DeptTreeNode[];
}

/** 用户（GLOSSARY: 系统账号，归属唯一主部门；内置账号 admin 是超级管理员） */
export interface UserItem {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  deptName: string | null;
  status: UserStatus;
  isBuiltin: boolean;
  isSuperAdmin: boolean;
}

/** 表单字段类型（原子组件 → 物理列类型映射见服务端规范化元数据） */
export type FormFieldType =
  | 'input'
  | 'textarea'
  | 'number'
  | 'date'
  | 'datetime'
  | 'radio'
  | 'checkbox'
  | 'select'
  | 'multiSelect'
  | 'switch';

export interface FieldOption {
  label: string;
  value: string;
}

export type FieldDefaultValue = string | number | boolean | string[] | null;

/** 表单字段元数据（后端校验并规范化后的白名单属性） */
export interface FormField {
  name: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  defaultValue: FieldDefaultValue;
  placeholder: string;
  options: FieldOption[];
  /** 隐藏/停用：运行时不显示、不接受输入，物理列与历史数据保留 */
  hidden: boolean;
}

/** 表单布局节点：字段引用或纯布局容器（分组 / 分栏 / 标签页） */
export type FormLayoutNode =
  | { type: 'field'; name: string }
  | { type: 'group'; title: string; children: FormLayoutNode[] }
  | { type: 'grid'; cols: number; cells: FormLayoutNode[][] }
  | { type: 'tabs'; tabs: Array<{ label: string; children: FormLayoutNode[] }> };

/** 表单（GLOSSARY: 一类业务数据的结构定义及其录入界面；一个表单拥有唯一一张业务数据表） */
export interface FormItem {
  id: number;
  name: string;
  tableName: string;
  fields: FormField[];
  layout: FormLayoutNode[];
  createdAt: string | null;
  updatedAt: string | null;
}

/** 业务记录：字段值按列名返回，系统字段为驼峰命名 */
export interface FormRecordItem {
  id: number;
  createdBy: number | null;
  createdAt: string | null;
  updatedBy: number | null;
  updatedAt: string | null;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
}

export interface FormRecordPage {
  list: FormRecordItem[];
  total: number;
  page: number;
  pageSize: number;
}
