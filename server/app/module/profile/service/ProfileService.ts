import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isSuperAdmin, SysUser } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';

/** 个人中心资料（仅当前登录用户本人）：含所属部门名称与是否内置超管，不含密码哈希 */
export interface ProfileInfo {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  deptName: string | null;
  isSuperAdmin: boolean;
}

/**
 * 个人中心（GLOSSARY: 个人中心是内置菜单之一）：只读写当前登录用户本人的资料与密码。
 * 所有写操作仅接收姓名/手机/邮箱/密码字段，请求体中传入的 id/userId/username 等他人或特权字段一律忽略。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ProfileService {
  @Inject()
  private readonly SysUser: typeof SysUser;

  @Inject()
  private readonly SysDept: typeof SysDept;

  /** 当前登录用户的本人资料（含所属部门名称；未分配部门时 deptName 为 null） */
  async getProfile(user: SysUser): Promise<ProfileInfo> {
    return this.toProfileInfo(user);
  }

  private async toProfileInfo(user: SysUser): Promise<ProfileInfo> {
    const deptId = user.deptId === null || user.deptId === undefined ? null : Number(user.deptId);
    const dept = deptId === null ? null : await this.SysDept.findOne({ id: deptId });
    return {
      id: Number(user.id),
      username: user.username,
      name: user.name,
      phone: user.phone ?? null,
      email: user.email ?? null,
      deptId,
      deptName: dept ? dept.name : null,
      isSuperAdmin: isSuperAdmin(user),
    };
  }
}
