import fsp from 'node:fs/promises';
import { compare, hash } from 'bcryptjs';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { IMAGE_MAX_BYTES, IMAGE_MIME_TYPES } from '../../../lib/image_upload.ts';
import { requireObject } from '../../../lib/validation.ts';
import { BCRYPT_ROUNDS, isSuperAdmin, SysUser } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import { FileService, type UploadFileInput } from '../../file/service/FileService.ts';
import { SysUserDept } from '../../dept/model/SysUserDept.ts';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  parseEmail,
  parseIdCard,
  parseName,
  parsePhone,
} from '../../user/lib/user-input.ts';

/** 个人中心资料（仅当前登录用户本人）：含所属部门名称与是否内置超管，不含密码哈希 */
export interface ProfileInfo {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  /** 身份证号（18 位国标格式，选填）；未设置时为 null */
  idCard: string | null;
  /** 主部门 id（兼容旧字段，无主部门时为 null） */
  deptId: number | null;
  /** 主部门名称（兼容旧字段） */
  deptName: string | null;
  /** 所属部门 id 集合（主部门在前，其余按 id 升序） */
  deptIds: number[];
  /** 主部门 id（至多一个，可为 null） */
  primaryDeptId: number | null;
  /** 所属部门名称集合（与 deptIds 一一对应、顺序一致） */
  deptNames: string[];
  isSuperAdmin: boolean;
  /** 头像免登录直链（/files/<uuid>）；未设置头像时为 null */
  avatarUrl: string | null;
}

/** 头像图片允许的 MIME 类型与大小上限（JPG/PNG/WebP ≤ 2MB，与文件域图片约束共用） */
const AVATAR_MIME_TYPES = IMAGE_MIME_TYPES;
const AVATAR_MAX_BYTES = IMAGE_MAX_BYTES;

function parseOldPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ApiError(400, '请输入原密码');
  }
  return value;
}

function parseNewPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ApiError(400, '请输入新密码');
  }
  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    throw new ApiError(400, `新密码长度需为 ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} 个字符`);
  }
  return value;
}

/**
 * 个人中心（GLOSSARY: 个人中心是内置菜单之一）：只读写当前登录用户本人的资料与密码。
 * 所有写操作仅接收姓名/手机/邮箱/身份证号/密码字段，请求体中传入的 id/userId/username 等他人或特权字段一律忽略。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ProfileService {
  @Inject()
  private readonly SysUser: typeof SysUser;

  @Inject()
  private readonly SysDept: typeof SysDept;

  @Inject()
  private readonly SysUserDept: typeof SysUserDept;

  @Inject()
  private readonly fileService: FileService;

  /** 当前登录用户的本人资料（含所属部门名称；未分配部门时 deptName 为 null） */
  async getProfile(user: SysUser): Promise<ProfileInfo> {
    return this.toProfileInfo(user);
  }

  /**
   * 修改本人资料：仅接受姓名/手机/邮箱/身份证号（校验规则与用户管理一致，未提交的字段保持不变；
   * 空手机/邮箱/身份证号保存为 null；身份证号小写 x 规范化为大写 X）。
   * 请求体中的 id/userId/username/deptId/status/roleIds/password 等其他字段一律忽略，仅更新当前令牌用户本人。
   */
  async updateProfile(user: SysUser, input: unknown): Promise<ProfileInfo> {
    const payload = requireObject(input);
    const changes: { name?: string; phone?: string | null; email?: string | null; idCard?: string | null } = {};
    if ('name' in payload) {
      changes.name = parseName(payload.name);
    }
    if ('phone' in payload) {
      changes.phone = parsePhone(payload.phone);
    }
    if ('email' in payload) {
      changes.email = parseEmail(payload.email);
    }
    if ('idCard' in payload) {
      changes.idCard = parseIdCard(payload.idCard);
    }
    if (Object.keys(changes).length > 0) {
      await this.SysUser.update({ id: user.id }, changes);
    }
    return this.toProfileInfo(await this.requireFreshUser(user));
  }

  /**
   * 修改本人密码：必须提供正确的原密码；新密码规则与用户管理一致（6-64 个字符），bcryptjs 哈希存储。
   * 校验与更新均针对当前令牌用户本人（请求体中的 id/userId/username 等字段忽略）。
   */
  async changePassword(user: SysUser, input: unknown): Promise<void> {
    const payload = requireObject(input);
    const oldPassword = parseOldPassword(payload.oldPassword);
    const newPassword = parseNewPassword(payload.newPassword);
    const fresh = await this.requireFreshUser(user);
    const matched = await compare(oldPassword, fresh.passwordHash);
    if (!matched) {
      throw new ApiError(400, '原密码不正确');
    }
    await this.SysUser.update({ id: fresh.id }, { passwordHash: await hash(newPassword, BCRYPT_ROUNDS) });
  }

  /**
   * 上传/更换本人头像：仅接受单张 jpg/png/webp 且不超过 2MB 的图片（仅作用于当前令牌用户本人）。
   * 头像文件以 source=system 存入文件域（自动归档到「系统文件/YYYY/MM/DD」）；旧头像随之软删（旧直链失效）。
   */
  async uploadAvatar(user: SysUser, files: UploadFileInput[], storageDir: string): Promise<ProfileInfo> {
    if (files.length !== 1) {
      throw new ApiError(400, '请选择一张头像图片');
    }
    const input = files[0];
    if (!AVATAR_MIME_TYPES.includes(input.mime)) {
      throw new ApiError(400, '仅支持 JPG/PNG/WebP 格式的图片');
    }
    const size = await fsp
      .stat(input.filepath)
      .then((stat) => stat.size)
      .catch(() => {
        throw new ApiError(400, '请选择头像图片');
      });
    if (size > AVATAR_MAX_BYTES) {
      throw new ApiError(400, '头像图片不能超过 2MB');
    }
    const fresh = await this.requireFreshUser(user);
    const oldAvatarFileId =
      fresh.avatarFileId === null || fresh.avatarFileId === undefined ? null : Number(fresh.avatarFileId);
    const uploaded = await this.fileService.uploadFiles(fresh, { source: 'system' }, files, storageDir);
    const newFileId = uploaded[0].id;
    if (oldAvatarFileId !== null && oldAvatarFileId !== newFileId) {
      await this.fileService.discardFile(oldAvatarFileId, Number(fresh.id));
    }
    await this.SysUser.update({ id: Number(fresh.id) }, { avatarFileId: newFileId });
    return this.toProfileInfo(await this.requireFreshUser(fresh));
  }

  /** 恢复默认头像：软删当前头像文件并清空引用（幂等；仅作用于当前令牌用户本人） */
  async removeAvatar(user: SysUser): Promise<ProfileInfo> {
    const fresh = await this.requireFreshUser(user);
    const avatarFileId =
      fresh.avatarFileId === null || fresh.avatarFileId === undefined ? null : Number(fresh.avatarFileId);
    if (avatarFileId !== null) {
      await this.fileService.discardFile(avatarFileId, Number(fresh.id));
      await this.SysUser.update({ id: Number(fresh.id) }, { avatarFileId: null });
    }
    return this.toProfileInfo(await this.requireFreshUser(fresh));
  }

  private async requireFreshUser(user: SysUser): Promise<SysUser> {
    const fresh = await this.SysUser.findOne({ id: Number(user.id) });
    if (!fresh || fresh.isDeleted) {
      throw new ApiError(401, '登录凭证无效，请重新登录');
    }
    return fresh;
  }

  private async toProfileInfo(user: SysUser): Promise<ProfileInfo> {
    const userId = Number(user.id);
    const depts = (await this.SysDept.find()).filter((dept) => !dept.isDeleted);
    const deptNames = new Map(depts.map((dept) => [Number(dept.id), dept.name]));
    const links = (await this.SysUserDept.find({ userId })).filter((link) => deptNames.has(Number(link.deptId)));
    let deptIds: number[];
    let primaryDeptId: number | null;
    if (links.length > 0) {
      primaryDeptId = links.find((link) => Boolean(link.isPrimary))?.deptId
        ? Number(links.find((link) => Boolean(link.isPrimary))!.deptId)
        : null;
      const others = [...new Set(links.map((link) => Number(link.deptId)))]
        .filter((deptId) => deptId !== primaryDeptId)
        .sort((a, b) => a - b);
      deptIds = primaryDeptId === null ? others : [primaryDeptId, ...others];
    } else {
      const legacy = user.deptId === null || user.deptId === undefined ? null : Number(user.deptId);
      if (legacy !== null && deptNames.has(legacy)) {
        deptIds = [legacy];
        primaryDeptId = legacy;
      } else {
        deptIds = [];
        primaryDeptId = null;
      }
    }
    return {
      id: userId,
      username: user.username,
      name: user.name,
      phone: user.phone ?? null,
      email: user.email ?? null,
      idCard: user.idCard ?? null,
      deptId: primaryDeptId,
      deptName: primaryDeptId === null ? null : (deptNames.get(primaryDeptId) ?? null),
      deptIds,
      primaryDeptId,
      deptNames: deptIds.map((deptId) => deptNames.get(deptId)!),
      isSuperAdmin: isSuperAdmin(user),
      avatarUrl: await this.fileService.getAvatarUrl(user),
    };
  }
}
