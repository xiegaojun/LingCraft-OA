import fs from 'node:fs';
import path from 'node:path';
import { AccessLevel, SingletonProto } from 'egg';

export interface ReleaseVersionInfo {
  /** 平台版本号（语义化版本；优先运行包元数据，开发环境回退根 package.json） */
  version: string;
  /** 版本包不可变唯一标识（开发环境无发布包元数据时为 dev 标识） */
  releaseId: string;
  /** 构建时间（ISO 字符串；开发环境无构建产物元数据时为 null） */
  buildTime: string | null;
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * 当前运行版本的只读信息（设置页展示与「检查最新版本」比对基线）。
 * 优先读取运行中发布包根目录的 release-meta.json / web/version.json；开发环境（无发布包元数据）的
 * version 以仓库根 package.json 为唯一来源（ADR-0027），web/dist/version.json 仅补充开发构建的
 * releaseId / buildTime，不覆盖根 package.json 的 version。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class ReleaseVersionService {
  readVersionInfo(packageRoot: string): ReleaseVersionInfo {
    const root = path.resolve(packageRoot);
    const releaseMeta = readJsonObject(path.join(root, 'release-meta.json'));
    const webVersion = readJsonObject(path.join(root, 'web', 'version.json'));
    const distVersion = readJsonObject(path.join(root, 'web', 'dist', 'version.json'));
    const rootPkg = readJsonObject(path.join(root, 'package.json'));

    const version =
      nonEmptyString(releaseMeta?.version) ??
      nonEmptyString(webVersion?.version) ??
      nonEmptyString(rootPkg?.version) ??
      '';
    const releaseId =
      nonEmptyString(releaseMeta?.releaseId) ??
      nonEmptyString(webVersion?.releaseId) ??
      nonEmptyString(distVersion?.releaseId) ??
      'dev';
    const buildTime =
      nonEmptyString(releaseMeta?.buildTime) ??
      nonEmptyString(webVersion?.buildTime) ??
      nonEmptyString(distVersion?.buildTime);

    return { version, releaseId, buildTime };
  }
}
