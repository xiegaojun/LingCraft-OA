import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

export type DeployEnvKey = 'test' | 'prod';
export type SslMode = 'certbot' | 'manual';

/** 非敏感证书元数据（绝不包含私钥） */
export interface DeployCertMeta {
  issuer?: string;
  expireAt?: string;
  daysLeft?: number;
  fingerprint?: string;
  updatedAt?: string;
  mode?: SslMode | string;
  [key: string]: unknown;
}

/**
 * 发布环境目标配置（票 #71「发布管理」）：固定 test / prod 两行。
 * serverId 为 null 表示未绑定远端 SSH 目标（本机目录模式）。
 * 证书私钥绝不入库，certMeta 仅保存证书元数据。
 */
@Model({ tableName: 'sys_deploy_env' })
export class SysDeployEnv extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(16), { allowNull: false, unique: true })
  declare envKey: DeployEnvKey;

  /** 关联 sys_deploy_server.id（NULL 表示未配置远端目标） */
  @Attribute(DataTypes.BIGINT, { allowNull: true })
  declare serverId: bigint | null;

  @Attribute(DataTypes.STRING(255), { allowNull: false })
  declare domain: string;

  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare backendPort: number;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare sslMode: SslMode;

  @Attribute(DataTypes.JSON, { allowNull: true })
  declare certMeta: unknown;

  @Attribute(DataTypes.BOOLEAN, { allowNull: false })
  declare maintenanceMode: boolean;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;
}
