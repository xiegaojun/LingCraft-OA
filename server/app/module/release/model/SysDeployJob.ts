import { Attribute, Model } from '@eggjs/orm-decorator';
import { Bone, DataTypes } from 'leoric';

/**
 * 发布/切换/转推任务台账（票 #71，切片 2 建表与查询合并，切片 3 写接口记录进度）。
 */
@Model({ tableName: 'sys_deploy_job' })
export class SysDeployJob extends Bone {
  @Attribute(DataTypes.BIGINT, { primary: true, autoIncrement: true })
  declare id: bigint;

  @Attribute(DataTypes.STRING(80), { allowNull: false, unique: true })
  declare taskId: string;

  @Attribute(DataTypes.STRING(16), { allowNull: false })
  declare envKey: string;

  @Attribute(DataTypes.STRING(32), { allowNull: false })
  declare action: string;

  @Attribute(DataTypes.STRING(80), { allowNull: true })
  declare releaseId: string | null;

  @Attribute(DataTypes.STRING(80), { allowNull: true })
  declare targetReleaseId: string | null;

  @Attribute(DataTypes.STRING(20), { allowNull: false })
  declare status: string;

  @Attribute(DataTypes.STRING(64), { allowNull: true })
  declare step: string | null;

  @Attribute(DataTypes.INTEGER, { allowNull: false })
  declare progress: number;

  /** 最近约 200 行日志尾部 */
  @Attribute(DataTypes.TEXT, { allowNull: true })
  declare logText: string | null;

  @Attribute(DataTypes.STRING(1024), { allowNull: true })
  declare error: string | null;

  @Attribute(DataTypes.STRING(64), { allowNull: true })
  declare operator: string | null;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare createdAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: false })
  declare updatedAt: Date;

  @Attribute(DataTypes.DATE, { allowNull: true })
  declare finishedAt: Date | null;
}
