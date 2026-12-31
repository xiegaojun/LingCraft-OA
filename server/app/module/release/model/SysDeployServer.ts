import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

export type DeployAuthType = 'password' | 'key';

/**
 * 发布目标 SSH 服务器（票 #71「发布管理」）：
 * 凭据（密码或 PEM 私钥）经 AES-256-GCM 加密后存 secret_enc，接口永不返回明文或密文。
 *
 * 注意：属性必须使用 `declare`（不能是 ES class field），否则会遮蔽 Leoric 的属性访问器。
 */
@Model({ tableName: 'sys_deploy_server' })
export class SysDeployServer extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare name: string;

  @Attribute(DataTypes.STRING(255), { allowNull: false })
  declare host: string;

  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare sshPort: number;

  @Attribute(DataTypes.STRING(64), { allowNull: false })
  declare username: string;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare authType: DeployAuthType;

  /** 加密凭据密文（base64url(iv).base64url(tag).base64url(cipher)） */
  @Attribute(DataTypes.TEXT, { allowNull: true })
  declare secretEnc: string | null;

  /** 已信任的主机密钥指纹（OpenSSH 风格 `SHA256:<base64 无填充>`，ADR-0021 TOFU；空表示尚未学习） */
  @Attribute(DataTypes.STRING(128), { allowNull: true })
  declare hostKeyFingerprint: string | null;

  @Attribute(DataTypes.STRING(255), { allowNull: false })
  declare remark: string;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
