import fsp from 'node:fs/promises';
import { compare, hashSync } from 'bcryptjs';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { IMAGE_MAX_BYTES, IMAGE_MIME_TYPES } from '../../../lib/image_upload.ts';
import { requireObject } from '../../../lib/validation.ts';
import { BCRYPT_ROUNDS, isSuperAdmin, SysUser } from '../../auth/model/SysUser.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import { FileService, type UploadFileInput } from '../../file/service/FileService.ts';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  parseEmail,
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
  deptId: number | null;
  deptName: string | null;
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
 * 所有写操作仅接收姓名/手机/邮箱/密码字段，请求体中传入的 id/userId/username 等他人或特权字段一律忽略。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ProfileService {
  @Inject()
  private readonly SysUser: typeof SysUser;

  @Inject()
  private readonly SysDept: typeof SysDept;

  @Inject()
  private readonly fileService: FileService;

  /** 当前登录用户的本人资料（含所属部门名称；未分配部门时 deptName 为 null） */
  async getProfile(user: SysUser): Promise<ProfileInfo> {
    return this.toProfileInfo(user);
  }

  /**
   * 修改本人资料：仅接受姓名/手机/邮箱（校验规则与用户管理一致，未提交的字段保持不变；空手机/邮箱保存为 null）。
   * 请求体中的 id/userId/username/deptId/status/roleIds/password 等其他字段一律忽略，仅更新当前令牌用户本人。
   */
  async updateProfile(user: SysUser, input: unknown): Promise<ProfileInfo> {
    const payload = requireObject(input);
    const changes: { name?: string; phone?: string | null; email?: string | null } = {};
    if ('name' in payload) {
      changes.name = parseName(payload.name);
    }
    if ('phone' in payload) {
      changes.phone = parsePhone(payload.phone);
    }
    if ('email' in payload) {
      changes.email = parseEmail(payload.email);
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
    await this.SysUser.update({ id: fresh.id }, { passwordHash: hashSync(newPassword, BCRYPT_ROUNDS) });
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
      await this.fileService.discardFile(oldAvatarFileId);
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
      await this.fileService.discardFile(avatarFileId);
      await this.SysUser.update({ id: Number(fresh.id) }, { avatarFileId: null });
    }
    return this.toProfileInfo(await this.requireFreshUser(fresh));
  }

  private async requireFreshUser(user: SysUser): Promise<SysUser> {
    const fresh = await this.SysUser.findOne({ id: Number(user.id) });
    if (!fresh) {
      throw new ApiError(401, '登录凭证无效，请重新登录');
    }
    return fresh;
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
      avatarUrl: await this.fileService.getAvatarUrl(user),
    };
  }
}
