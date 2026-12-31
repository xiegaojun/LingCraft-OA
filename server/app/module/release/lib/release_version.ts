import fs from 'node:fs';
import path from 'node:path';
import { ApiError } from '../../../lib/api_response.ts';

export const RELEASE_VERSION_MAX_LENGTH = 50;
/** 语义化版本号：x.y.z，可带 -beta.1 类预发布后缀（与发布弹窗校验口径一致） */
export const RELEASE_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** 读取根 package.json 的 version（版本号唯一来源）；缺失或不可读返回空串 */
export function readRootPackageVersion(packageRoot: string): string {
  try {
    const raw = fs.readFileSync(path.join(path.resolve(packageRoot), 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    const version = (parsed as Record<string, unknown>).version;
    return typeof version === 'string' ? version.trim() : '';
  } catch {
    return '';
  }
}

/** 校验发布版本号：非法类型/空串/超长/格式不符一律 400 */
export function assertReleaseVersion(
  value: unknown,
  message = '版本号格式不正确：需为 x.y.z（可带 -beta.1 类后缀），最长 50 字符',
): string {
  if (typeof value !== 'string') throw new ApiError(400, message);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > RELEASE_VERSION_MAX_LENGTH || !RELEASE_VERSION_PATTERN.test(trimmed)) {
    throw new ApiError(400, message);
  }
  return trimmed;
}

/** 发布版本号解析：显式传入按校验语义处理；缺省（不传 / null）回退根 package.json 的 version */
export function resolvePublishVersion(packageRoot: string, rawVersion: unknown): string {
  if (rawVersion === undefined || rawVersion === null) {
    const fallback = readRootPackageVersion(packageRoot);
    if (!fallback) throw new ApiError(400, '未传入版本号，且无法读取项目根 package.json 的 version');
    return assertReleaseVersion(
      fallback,
      '项目根 package.json 的 version 格式不正确：需为 x.y.z（可带 -beta.1 类后缀），最长 50 字符',
    );
  }
  return assertReleaseVersion(rawVersion);
}
