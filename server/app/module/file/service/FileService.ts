import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { rawQuery } from '../../../lib/raw_query.ts';
import type { SysUser } from '../../auth/model/SysUser.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import { SysFile, type FileSource } from '../model/SysFile.ts';
import {
  BUSINESS_ROOT_FOLDER,
  SYSTEM_ROOT_FOLDER,
  SysFileFolder,
  type FolderKind,
} from '../model/SysFileFolder.ts';

/** 文件列表项 / 上传结果（不含物理路径） */
export interface FileItem {
  id: number;
  name: string;
  key: string;
  url: string;
  size: number;
  mime: string;
  folderId: number;
  folderName: string;
  folderPath: string[];
  source: FileSource;
  uploaderId: number | null;
  uploaderName: string | null;
  createdAt: string | null;
}

/** 文件夹树节点（readonly：system/business 归档文件夹为只读） */
export interface FolderTreeNode {
  id: number;
  name: string;
  parentId: number | null;
  kind: FolderKind;
  sort: number;
  readonly: boolean;
  children: FolderTreeNode[];
}

/** multipart 解析后的待存储文件（Egg multipart 临时文件元数据） */
export interface UploadFileInput {
  filepath: string;
  filename: string;
  mime: string;
}

export interface UploadFilesOptions {
  source: FileSource;
  folderId?: unknown;
}

export interface ResolvedPublicFile {
  file: SysFile;
  absPath: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_NAME_MAX_LENGTH = 255;
const MIME_MAX_LENGTH = 128;
const DEFAULT_MIME = 'application/octet-stream';

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 解析上传来源：缺省按 file（文件管理上传）处理；其余必须是 system / business / file */
export function parseUploadSource(raw: unknown): FileSource {
  if (raw === undefined || raw === null || raw === '') {
    return 'file';
  }
  if (raw === 'system' || raw === 'business' || raw === 'file') {
    return raw;
  }
  throw new ApiError(400, '不支持的文件来源');
}

function parsePositiveId(raw: unknown, message: string): number {
  let value: number;
  if (typeof raw === 'number') {
    value = raw;
  } else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    value = Number(raw.trim());
  } else {
    throw new ApiError(400, message);
  }
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ApiError(400, message);
  }
  return value;
}

/** 原始文件名清洗：去路径分隔符与控制字符，超长保留扩展名截断；空名回退占位名 */
function sanitizeFileName(raw: string): string {
  const base = path
    .basename(String(raw ?? '').replace(/\\/g, '/'))
    .replace(/\0/g, '')
    .trim();
  const name = base || '未命名文件';
  if (name.length <= FILE_NAME_MAX_LENGTH) {
    return name;
  }
  const ext = path.extname(name).slice(0, 20);
  return `${name.slice(0, FILE_NAME_MAX_LENGTH - ext.length)}${ext}`;
}

function sanitizeMime(raw: string): string {
  const mime = String(raw ?? '')
    .trim()
    .slice(0, MIME_MAX_LENGTH);
  return mime || DEFAULT_MIME;
}

function toNullableNumber(value: bigint | number | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

/** 把 multipart 临时文件移入存储目录（跨盘 EXDEV 时退化为复制后删除临时文件） */
async function moveIntoStorage(tempPath: string, destPath: string): Promise<void> {
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  try {
    await fsp.rename(tempPath, destPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
      await fsp.copyFile(tempPath, destPath);
      await fsp.rm(tempPath, { force: true });
      return;
    }
    throw error;
  }
}

/** 从根到指定文件夹的名称路径（用于归档位置展示与断言） */
function buildFolderPath(folderId: number, foldersById: Map<number, SysFileFolder>): string[] {
  const names: string[] = [];
  const visited = new Set<number>();
  let current = foldersById.get(folderId);
  while (current && !visited.has(Number(current.id))) {
    visited.add(Number(current.id));
    names.unshift(current.name);
    const parentId = toNullableNumber(current.parentId);
    current = parentId === null ? undefined : foldersById.get(parentId);
  }
  return names;
}

/**
 * 文件域服务（ADR-0007）：本地磁盘存储 + 元数据表 + 随机 UUID 直链。
 * - 上传：source=system/business 自动归档到固定根「系统文件」/「业务文件」下的 YYYY/MM/DD（本地时区，只读归档）；
 *   source=file 必须指定用户文件夹（kind=user）。
 * - 直链：/files/<uuid> 免登录，按元数据非软删校验；软删或未知 key 一律 404。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class FileService {
  @Inject()
  private readonly SysFile: typeof SysFile;

  @Inject()
  private readonly SysFileFolder: typeof SysFileFolder;

  async uploadFiles(
    user: SysUser,
    options: UploadFilesOptions,
    files: UploadFileInput[],
    storageDir: string,
  ): Promise<FileItem[]> {
    if (files.length === 0) {
      throw new ApiError(400, '请选择要上传的文件');
    }
    const folder =
      options.source === 'file'
        ? await this.requireUserFolder(options.folderId)
        : await this.ensureArchiveFolder(options.source, new Date());

    const foldersById = new Map((await this.SysFileFolder.find()).map((item) => [Number(item.id), item]));
    const folderPath = buildFolderPath(Number(folder.id), foldersById);
    const uploaderName = user.name ?? null;
    const rootDir = path.resolve(storageDir);

    const created: SysFile[] = [];
    const storedPaths: string[] = [];
    try {
      for (const input of files) {
        const storageKey = randomUUID();
        const absPath = path.join(rootDir, storageKey);
        await moveIntoStorage(input.filepath, absPath);
        storedPaths.push(absPath);
        const stat = await fsp.stat(absPath);
        const record = await this.SysFile.create({
          name: sanitizeFileName(input.filename),
          storageKey,
          size: stat.size,
          mime: sanitizeMime(input.mime),
          folderId: Number(folder.id),
          source: options.source,
          uploaderId: Number(user.id),
          isDeleted: false,
        });
        created.push(record);
      }
    } catch (error) {
      await this.rollbackUpload(created, storedPaths);
      throw error;
    }

    return created.map((record) =>
      this.toFileItem(record, folder.name, folderPath, toNullableNumber(record.uploaderId), uploaderName),
    );
  }

  /** 免登录直链解析：校验 UUID 格式、非软删元数据与物理文件存在性；任何不满足均 404 */
  async resolvePublicFile(key: string, storageDir: string): Promise<ResolvedPublicFile> {
    if (!UUID_PATTERN.test(key)) {
      throw new ApiError(404, '文件不存在或已删除');
    }
    const file = await this.SysFile.findOne({ storageKey: key });
    if (!file || file.isDeleted) {
      throw new ApiError(404, '文件不存在或已删除');
    }
    const absPath = path.join(path.resolve(storageDir), file.storageKey);
    try {
      await fsp.access(absPath);
    } catch {
      throw new ApiError(404, '文件不存在或已删除');
    }
    return { file, absPath };
  }

  private toFileItem(
    record: SysFile,
    folderName: string,
    folderPath: string[],
    uploaderId: number | null,
    uploaderName: string | null,
  ): FileItem {
    return {
      id: Number(record.id),
      name: record.name,
      key: record.storageKey,
      url: `/files/${record.storageKey}`,
      size: Number(record.size),
      mime: record.mime,
      folderId: Number(record.folderId),
      folderName,
      folderPath,
      source: record.source,
      uploaderId,
      uploaderName,
      createdAt: formatDateTime(record.createdAt),
    };
  }

  private async rollbackUpload(created: SysFile[], storedPaths: string[]): Promise<void> {
    for (const absPath of storedPaths) {
      await fsp.rm(absPath, { force: true }).catch(() => undefined);
    }
    if (created.length > 0) {
      const placeholders = created.map(() => '?').join(', ');
      await rawQuery(
        this.SysFile,
        `DELETE FROM \`sys_file\` WHERE id IN (${placeholders})`,
        created.map((record) => Number(record.id)),
      ).catch(() => undefined);
    }
  }

  private async requireUserFolder(rawFolderId: unknown): Promise<SysFileFolder> {
    const folderId = parsePositiveId(rawFolderId, '请选择上传的文件夹');
    const folder = await this.SysFileFolder.findOne({ id: folderId });
    if (!folder) {
      throw new ApiError(404, '文件夹不存在');
    }
    if (folder.kind !== 'user') {
      throw new ApiError(400, '归档文件夹只读，只能上传到用户文件夹');
    }
    return folder;
  }

  /** 确保归档目录存在：固定根「系统文件」/「业务文件」→ YYYY → MM → DD（本地时区） */
  private async ensureArchiveFolder(kind: 'system' | 'business', date: Date): Promise<SysFileFolder> {
    const rootName = kind === 'system' ? SYSTEM_ROOT_FOLDER : BUSINESS_ROOT_FOLDER;
    let current = await this.SysFileFolder.findOne({ name: rootName, parentId: null });
    if (!current) {
      current = await this.SysFileFolder.create({
        name: rootName,
        parentId: null,
        kind,
        sort: kind === 'system' ? 10 : 20,
      });
    }
    const segments = [String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate())];
    for (const segment of segments) {
      const parentId = Number(current.id);
      let child = await this.SysFileFolder.findOne({ name: segment, parentId });
      if (!child) {
        child = await this.SysFileFolder.create({ name: segment, parentId, kind, sort: 10 });
      }
      current = child;
    }
    return current;
  }
}
