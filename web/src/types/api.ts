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
