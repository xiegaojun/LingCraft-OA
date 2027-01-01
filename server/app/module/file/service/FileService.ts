import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { IMAGE_MAX_BYTES, IMAGE_MIME_TYPES } from '../../../lib/image_upload.ts';
import type { ListPage, ListQuery } from '../../../lib/list_query.ts';
import { rawQuery } from '../../../lib/raw_query.ts';
import { parseTableSort } from '../../../lib/table_sort.ts';
import { requireObject } from '../../../lib/validation.ts';
import type { SysUser } from '../../auth/model/SysUser.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import { buildFolderPath } from '../lib/folder-path.ts';
import { SysFile, type FileSource } from '../model/SysFile.ts';
import { BUSINESS_ROOT_FOLDER, SYSTEM_ROOT_FOLDER, SysFileFolder, type FolderKind } from '../model/SysFileFolder.ts';

/** 文件列表项 / 上传结果（不含物理路径） */
export interface FileItem {
  id: number;
  name: string;
  key: string;
  url: string;
  size: number;
  mime: string;
  folderId: number | null;
  folderName: string;
  folderPath: string[];
  source: FileSource;
  uploaderId: number | null;
  uploaderName: string | null;
  createdAt: string | null;
}

/** 文件夹项（readonly：system/business 归档文件夹只读） */
export interface FolderItem {
  id: number;
  name: string;
  parentId: number | null;
  kind: FolderKind;
  sort: number;
  readonly: boolean;
}

/** 文件夹树节点 */
export interface FolderTreeNode extends FolderItem {
  children: FolderTreeNode[];
}

/** multipart 解析后的待存储文件（Egg multipart 临时文件元数据） */
export interface UploadFileInput {
  filepath: string;
  filename: string;
  mime: string;
}

/** 上传用途：menu-icon 要求单张图片（png/jpg/webp ≤2MB），其余上传不受此约束 */
export type UploadPurpose = 'menu-icon';

/** 资源管理器页签文件排序方式（旧参数 sort）：name 名称升序 / date 修改日期降序（默认，最新上传在前）/ size 大小降序 */
export type FileSort = 'name' | 'date' | 'size';

/** 文件排序对应 SQL（白名单常量，不拼接用户输入） */
const FILE_SORT_ORDER_SQL: Record<FileSort, string> = {
  date: '`f`.`created_at` DESC, `f`.`id` DESC',
  name: 'LOWER(`f`.`name`) ASC, `f`.`id` ASC',
  size: '`f`.`size` DESC, `f`.`id` DESC',
};

/** 列排序（ADR-0026）文件列表白名单：逻辑字段名 → 安全 SQL 列表达式 */
const FILE_TABLE_SORT_FIELDS: Readonly<Record<string, string>> = {
  id: '`f`.`id`',
  name: '`f`.`name`',
  size: '`f`.`size`',
  mime: '`f`.`mime`',
  source: '`f`.`source`',
  createdAt: '`f`.`created_at`',
};

/** 文件列表排序参数：列排序（ADR-0026）sortField / sortOrder 与资源管理器页签旧参数 sort */
export interface FileListSortInput {
  sort?: unknown;
  sortField?: unknown;
  sortOrder?: unknown;
}

/** 解析文件列表排序参数：缺省/空串 → date；仅支持 name / date / size，其余 400「排序方式不正确」 */
export function parseFileSort(raw: unknown): FileSort {
  if (raw === undefined || raw === null || raw === '') {
    return 'date';
  }
  if (raw === 'name' || raw === 'date' || raw === 'size') {
    return raw;
  }
  throw new ApiError(400, '排序方式不正确');
}

/**
 * 文件列表 ORDER BY 子句（仅白名单常量，不拼接用户输入）：
 * - 传入 sortField 或 sortOrder 时走共享列排序白名单（缺省 createdAt 倒序最新在前，非法字段/方向 400，id 同向兜底）；
 * - 未传新参数时沿用资源管理器页签旧参数 sort（缺省 date，顺序与 createdAt 倒序一致）。
 */
function resolveFileOrderBySql(input: FileListSortInput): string {
  if (input.sortField !== undefined || input.sortOrder !== undefined) {
    const sort = parseTableSort(
      { sortField: input.sortField, sortOrder: input.sortOrder },
      { fields: FILE_TABLE_SORT_FIELDS, tiebreakers: ['`f`.`id`'] },
    );
    return sort.orderBySql ?? FILE_SORT_ORDER_SQL.date;
  }
  return FILE_SORT_ORDER_SQL[parseFileSort(input.sort)];
}

export interface UploadFilesOptions {
  source: FileSource;
  folderId?: unknown;
  purpose?: UploadPurpose;
}

export interface ResolvedFile {
  file: SysFile;
  absPath: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_NAME_MAX_LENGTH = 255;
const FOLDER_NAME_MAX_LENGTH = 64;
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

/** 解析上传用途：缺省为普通上传；仅支持 menu-icon（菜单图片图标） */
export function parseUploadPurpose(raw: unknown): UploadPurpose | undefined {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (raw === 'menu-icon') {
    return raw;
  }
  throw new ApiError(400, '不支持的上传用途');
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

function parsePathVariableId(raw: unknown, notFoundMessage: string): number {
  const text = typeof raw === 'number' ? String(raw) : String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) {
    throw new ApiError(404, notFoundMessage);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ApiError(404, notFoundMessage);
  }
  return value;
}

function parseFolderName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入文件夹名称');
  }
  const name = value.trim();
  if (name.length > FOLDER_NAME_MAX_LENGTH) {
    throw new ApiError(400, `文件夹名称不能超过 ${FOLDER_NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

function parseFileName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入文件名');
  }
  const name = value.trim();
  if (name.length > FILE_NAME_MAX_LENGTH) {
    throw new ApiError(400, `文件名不能超过 ${FILE_NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

/** 列表的文件夹筛选参数：未传/空串表示全部文件夹，'root' 表示根目录（folder_id 为空），其余必须是正整数 id，否则 400 */
function parseOptionalFolderFilter(raw: unknown): number | 'root' | null {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  if (raw === 'root') {
    return 'root';
  }
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(text)) {
    throw new ApiError(400, '文件夹参数不正确');
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ApiError(400, '文件夹参数不正确');
  }
  return value;
}

/** LIKE 通配符字面转义（配合 MySQL 默认反斜杠转义） */
function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (char) => `\\${char}`);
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

/** 图片文件元数据约束：仅 JPG/PNG/WebP 且 ≤2MB，否则 400 */
function assertImageFileMeta(mime: string, size: number): void {
  if (!IMAGE_MIME_TYPES.includes(mime)) {
    throw new ApiError(400, '仅支持 JPG/PNG/WebP 格式的图片');
  }
  if (size > IMAGE_MAX_BYTES) {
    throw new ApiError(400, '图片不能超过 2MB');
  }
}

/** 菜单图片图标上传校验：用途为 menu-icon 时仅接受单张 png/jpg/webp 且 ≤2MB */
async function assertMenuIconImage(input: UploadFileInput): Promise<void> {
  if (!IMAGE_MIME_TYPES.includes(input.mime)) {
    throw new ApiError(400, '菜单图标仅支持 JPG/PNG/WebP 格式的图片');
  }
  const size = await fsp.stat(input.filepath).then(
    (stat) => stat.size,
    () => {
      throw new ApiError(400, '请选择菜单图标图片');
    },
  );
  if (size > IMAGE_MAX_BYTES) {
    throw new ApiError(400, '菜单图标图片不能超过 2MB');
  }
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

/**
 * 文件域服务（ADR-0007）：本地磁盘存储 + 元数据表 + 随机 UUID 直链。
 * - 上传：source=system/business 自动归档到固定根「系统文件」/「业务文件」下的 YYYY/MM/DD（本地时区，只读归档）；
 *   source=file 必须指定用户文件夹（kind=user）。
 * - 直链：/files/<uuid> 免登录，按元数据非软删校验；软删或未知 key 一律 404。
 * - 文件管理：文件夹树/增删改移（归档只读、删除用户文件夹递归软删其中文件）、文件列表/改名/移动/软删/下载。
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
    if (options.purpose === 'menu-icon') {
      for (const input of files) {
        await assertMenuIconImage(input);
      }
    }
    const folder =
      options.source === 'file'
        ? await this.requireUserFolder(options.folderId)
        : await this.ensureArchiveFolder(options.source, new Date());

    const foldersById = await this.loadFoldersMap();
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
  async resolvePublicFile(key: string, storageDir: string): Promise<ResolvedFile> {
    if (!UUID_PATTERN.test(key)) {
      throw new ApiError(404, '文件不存在或已删除');
    }
    const file = await this.SysFile.findOne({ storageKey: key });
    if (!file || file.isDeleted) {
      throw new ApiError(404, '文件不存在或已删除');
    }
    return this.resolvePhysicalFile(file, storageDir);
  }

  /** 文件下载解析（文件管理内下载，需权限由控制器校验）：非软删且物理文件存在 */
  async resolveDownload(rawId: unknown, storageDir: string): Promise<ResolvedFile> {
    const file = await this.requireActiveFile(rawId);
    return this.resolvePhysicalFile(file, storageDir);
  }

  /** 文件夹树：归档根（系统文件/业务文件）+ 日期层级 + 用户文件夹，按 sort/id 升序（排除已软删文件夹） */
  async listFolderTree(): Promise<FolderTreeNode[]> {
    const folders = (await this.SysFileFolder.find().order('sort', 'asc').order('id', 'asc')).filter(
      (folder) => !folder.isDeleted,
    );
    const nodes = new Map<number, FolderTreeNode>();
    for (const folder of folders) {
      const item = this.toFolderItem(folder);
      nodes.set(item.id, { ...item, children: [] });
    }
    const roots: FolderTreeNode[] = [];
    for (const folder of folders) {
      const node = nodes.get(Number(folder.id))!;
      const parentId = toNullableNumber(folder.parentId);
      const parent = parentId === null ? undefined : nodes.get(parentId);
      if (parent) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    }
    return roots;
  }

  /** 新建用户文件夹（parentId 为空表示根级；父文件夹必须是用户文件夹，同级不可重名） */
  async createFolder(input: unknown): Promise<FolderItem> {
    const payload = requireObject(input);
    const name = parseFolderName(payload.name);
    const allFolders = await this.getAllFolders();
    const parentId = this.requireUserParentFolder(allFolders, payload.parentId);
    this.assertSiblingNameFree(allFolders, name, parentId, null);
    const maxSort = allFolders
      .filter((folder) => toNullableNumber(folder.parentId) === parentId)
      .reduce((max, folder) => Math.max(max, Number(folder.sort)), 0);
    const folder = await this.SysFileFolder.create({
      name,
      parentId,
      kind: 'user',
      sort: maxSort + 10,
      isDeleted: false,
    });
    return this.toFolderItem(folder);
  }

  /** 重命名用户文件夹（归档文件夹只读） */
  async renameFolder(rawId: unknown, input: unknown): Promise<FolderItem> {
    const folder = await this.requireFolder(rawId);
    if (folder.kind !== 'user') {
      throw new ApiError(400, '归档文件夹只读，不可修改');
    }
    const payload = requireObject(input);
    const name = parseFolderName(payload.name);
    const allFolders = await this.getAllFolders();
    this.assertSiblingNameFree(allFolders, name, toNullableNumber(folder.parentId), Number(folder.id));
    await this.SysFileFolder.update({ id: Number(folder.id) }, { name });
    return { ...this.toFolderItem(folder), name };
  }

  /** 移动用户文件夹（目标必须是根级 null 或用户文件夹；不能移动到自身/子孙；归档只读） */
  async moveFolder(rawId: unknown, input: unknown): Promise<FolderItem> {
    const folder = await this.requireFolder(rawId);
    if (folder.kind !== 'user') {
      throw new ApiError(400, '归档文件夹只读，不可移动');
    }
    const payload = requireObject(input);
    const allFolders = await this.getAllFolders();
    const folderId = Number(folder.id);
    const parentId = this.requireUserParentFolder(allFolders, payload.parentId);
    if (parentId !== null) {
      if (parentId === folderId) {
        throw new ApiError(400, '不能移动到自身或其子文件夹');
      }
      const byId = new Map(allFolders.map((item) => [Number(item.id), item]));
      const visited = new Set<number>();
      let cursor: number | null = parentId;
      while (cursor !== null && !visited.has(cursor)) {
        if (cursor === folderId) {
          throw new ApiError(400, '不能移动到自身或其子文件夹');
        }
        visited.add(cursor);
        const node = byId.get(cursor);
        cursor = node ? toNullableNumber(node.parentId) : null;
      }
    }
    this.assertSiblingNameFree(allFolders, folder.name, parentId, folderId);
    await this.SysFileFolder.update({ id: folderId }, { parentId });
    return { ...this.toFolderItem(folder), parentId };
  }

  /**
   * 删除用户文件夹（软删进入回收站）：递归软删子文件夹（各自成为内置应用页签条目）并软删其中未删除文件
   * （文件各自记为当前账号删除进文件页签）；归档文件夹只读不可删除；文件夹与文件条目恢复/彻底删除互不联动。
   */
  async deleteFolder(rawId: unknown, deletedBy: number): Promise<void> {
    const folder = await this.requireFolder(rawId);
    if (folder.kind !== 'user') {
      throw new ApiError(400, '归档文件夹只读，不可删除');
    }
    const allFolders = await this.getAllFolders();
    const childrenByParent = new Map<number, number[]>();
    for (const item of allFolders) {
      const parentId = toNullableNumber(item.parentId);
      if (parentId === null) continue;
      const list = childrenByParent.get(parentId) ?? [];
      list.push(Number(item.id));
      childrenByParent.set(parentId, list);
    }
    const ids: number[] = [];
    const stack = [Number(folder.id)];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (ids.includes(id)) continue;
      ids.push(id);
      stack.push(...(childrenByParent.get(id) ?? []));
    }
    const placeholders = ids.map(() => '?').join(', ');
    await rawQuery(
      this.SysFile,
      `UPDATE \`sys_file\` SET \`is_deleted\` = 1, \`deleted_by\` = ?, \`deleted_at\` = NOW(), \`updated_at\` = NOW() WHERE \`folder_id\` IN (${placeholders}) AND \`is_deleted\` = 0`,
      [deletedBy, ...ids],
    );
    await rawQuery(
      this.SysFileFolder,
      `UPDATE \`sys_file_folder\` SET \`is_deleted\` = 1, \`deleted_by\` = ?, \`deleted_at\` = NOW(), \`updated_at\` = NOW() WHERE \`id\` IN (${placeholders}) AND \`is_deleted\` = 0`,
      [deletedBy, ...ids],
    );
  }

  /** 文件列表（统一分页形状）：按文件夹（可选，含全部或 'root' 根目录）、关键词（文件名模糊，忽略大小写）过滤，支持列排序与资源管理器旧排序参数 */
  async listFiles(
    query: ListQuery,
    rawFolderId: unknown,
    sortInput: FileListSortInput = {},
  ): Promise<ListPage<FileItem>> {
    const orderBySql = resolveFileOrderBySql(sortInput);
    const folderId = parseOptionalFolderFilter(rawFolderId);
    if (typeof folderId === 'number') {
      const folder = await this.SysFileFolder.findOne({ id: folderId });
      if (!folder) {
        throw new ApiError(404, '文件夹不存在');
      }
    }
    return this.queryFilePage(query, folderId, orderBySql);
  }

  /** 跨文件夹全局搜索（统一分页形状）：按文件名模糊匹配全部未软删文件（含归档），返回所在文件夹路径，支持列排序与资源管理器旧排序参数 */
  async searchFiles(query: ListQuery, sortInput: FileListSortInput = {}): Promise<ListPage<FileItem>> {
    return this.queryFilePage(query, null, resolveFileOrderBySql(sortInput));
  }

  /** 文件分页查询公共实现：folderId 为 null 时不限文件夹（全局）、'root' 仅根目录文件（folder_id 为空）；orderBySql 为白名单校验后的排序子句 */
  private async queryFilePage(
    query: ListQuery,
    folderId: number | 'root' | null,
    orderBySql: string,
  ): Promise<ListPage<FileItem>> {
    const where: string[] = ['f.is_deleted = 0'];
    const params: unknown[] = [];
    if (folderId === 'root') {
      where.push('f.folder_id IS NULL');
    } else if (folderId !== null) {
      where.push('f.folder_id = ?');
      params.push(folderId);
    }
    const keyword = query.keyword.trim().toLowerCase();
    if (keyword) {
      where.push('LOWER(f.name) LIKE ?');
      params.push(`%${escapeLike(keyword)}%`);
    }
    const whereSql = where.join(' AND ');
    const countResult = await rawQuery(
      this.SysFile,
      `SELECT COUNT(*) AS total FROM \`sys_file\` f WHERE ${whereSql}`,
      params,
    );
    const total = Number(countResult.rows?.[0]?.total ?? 0);
    const offset = (query.page - 1) * query.pageSize;
    const result = await rawQuery(
      this.SysFile,
      `SELECT f.id, f.name, f.storage_key, f.size, f.mime, f.folder_id, f.source, f.uploader_id, f.created_at,
              fo.name AS folder_name, u.name AS uploader_name
       FROM \`sys_file\` f
       LEFT JOIN \`sys_file_folder\` fo ON fo.id = f.folder_id AND fo.is_deleted = 0
       LEFT JOIN \`sys_user\` u ON u.id = f.uploader_id
       WHERE ${whereSql}
       ORDER BY ${orderBySql}
       LIMIT ${query.pageSize} OFFSET ${offset}`,
      params,
    );
    const foldersById = await this.loadFoldersMap();
    const list = (result.rows ?? []).map((row) => this.rowToFileItem(row, foldersById));
    return { list, total, page: query.page, pageSize: query.pageSize };
  }

  /** 重命名文件（非软删文件；归档文件夹内的文件同样可重命名） */
  async renameFile(rawId: unknown, input: unknown): Promise<FileItem> {
    const file = await this.requireActiveFile(rawId);
    const payload = requireObject(input);
    const name = parseFileName(payload.name);
    await this.SysFile.update({ id: Number(file.id) }, { name });
    return this.buildFileItem(Number(file.id));
  }

  /** 移动文件到用户文件夹（目标必须是用户文件夹；归档只读） */
  async moveFile(rawId: unknown, input: unknown): Promise<FileItem> {
    const file = await this.requireActiveFile(rawId);
    const payload = requireObject(input);
    const folderId = parsePositiveId(payload.folderId, '请选择文件夹');
    const folder = await this.SysFileFolder.findOne({ id: folderId });
    if (!folder || folder.isDeleted) {
      throw new ApiError(404, '文件夹不存在');
    }
    if (folder.kind !== 'user') {
      throw new ApiError(400, '归档文件夹只读，只能移动到用户文件夹');
    }
    if (toNullableNumber(file.folderId) !== folderId) {
      await this.SysFile.update({ id: Number(file.id) }, { folderId });
    }
    return this.buildFileItem(Number(file.id));
  }

  /**
   * 校验菜单图片图标（文件域图片直链 /files/<uuid> 或裸文件 key）：
   * 须指向文件域内非软删、JPG/PNG/WebP 且 ≤2MB 的图片，返回规范化直链；否则 400。
   */
  async normalizeImageFileUrl(raw: unknown): Promise<string> {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new ApiError(400, '请上传菜单图标图片');
    }
    const value = raw.trim();
    const key = value.startsWith('/files/') ? value.slice('/files/'.length) : value;
    if (!UUID_PATTERN.test(key)) {
      throw new ApiError(400, '菜单图片图标须为文件域图片地址或文件 key');
    }
    const file = await this.SysFile.findOne({ storageKey: key });
    if (!file || file.isDeleted) {
      throw new ApiError(400, '菜单图标图片不存在或已删除');
    }
    assertImageFileMeta(file.mime, Number(file.size));
    return `/files/${file.storageKey}`;
  }

  /** 用户头像直链：头像文件未设置或已软删时返回 null（前端回退默认首字母头像） */
  async getAvatarUrl(user: Pick<SysUser, 'avatarFileId'>): Promise<string | null> {
    const avatarFileId = user.avatarFileId;
    if (avatarFileId === null || avatarFileId === undefined) {
      return null;
    }
    const file = await this.SysFile.findOne({ id: Number(avatarFileId) });
    if (!file || file.isDeleted) {
      return null;
    }
    return `/files/${file.storageKey}`;
  }

  /** 按文件 id 软删并记为 deletedBy 删除（用于更换/恢复默认头像时废弃旧头像文件，不影响未知 id） */
  async discardFile(fileId: number, deletedBy: number): Promise<void> {
    await rawQuery(
      this.SysFile,
      'UPDATE `sys_file` SET `is_deleted` = 1, `deleted_by` = ?, `deleted_at` = NOW(), `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 0',
      [deletedBy, fileId],
    );
  }

  /** 软删文件并记录删除人与删除时间（保留物理文件与元数据记录，直链与列表随即失效；彻底删除见回收站） */
  async deleteFile(rawId: unknown, deletedBy: number): Promise<void> {
    const file = await this.requireActiveFile(rawId);
    await rawQuery(
      this.SysFile,
      'UPDATE `sys_file` SET `is_deleted` = 1, `deleted_by` = ?, `deleted_at` = NOW(), `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 0',
      [deletedBy, Number(file.id)],
    );
  }

  private async resolvePhysicalFile(file: SysFile, storageDir: string): Promise<ResolvedFile> {
    const absPath = path.join(path.resolve(storageDir), file.storageKey);
    try {
      await fsp.access(absPath);
    } catch {
      throw new ApiError(404, '文件不存在或已删除');
    }
    return { file, absPath };
  }

  private toFolderItem(folder: SysFileFolder): FolderItem {
    return {
      id: Number(folder.id),
      name: folder.name,
      parentId: toNullableNumber(folder.parentId),
      kind: folder.kind,
      sort: Number(folder.sort),
      readonly: folder.kind !== 'user',
    };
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
      folderId: toNullableNumber(record.folderId),
      folderName,
      folderPath,
      source: record.source,
      uploaderId,
      uploaderName,
      createdAt: formatDateTime(record.createdAt),
    };
  }

  private rowToFileItem(row: Record<string, unknown>, foldersById: Map<number, SysFileFolder>): FileItem {
    const folderId = toNullableNumber(row.folder_id as number | bigint | null | undefined);
    const folder = folderId === null ? undefined : foldersById.get(folderId);
    return {
      id: Number(row.id),
      name: String(row.name),
      key: String(row.storage_key),
      url: `/files/${String(row.storage_key)}`,
      size: Number(row.size),
      mime: String(row.mime),
      folderId,
      folderName: folder?.name ?? String(row.folder_name ?? ''),
      folderPath: buildFolderPath(folderId, foldersById),
      source: String(row.source) as FileSource,
      uploaderId: toNullableNumber(row.uploader_id as number | null),
      uploaderName: row.uploader_name === null || row.uploader_name === undefined ? null : String(row.uploader_name),
      createdAt: formatDateTime(row.created_at),
    };
  }

  private async buildFileItem(fileId: number): Promise<FileItem> {
    const file = await this.SysFile.findOne({ id: fileId });
    if (!file) {
      throw new ApiError(404, '文件不存在或已删除');
    }
    const foldersById = await this.loadFoldersMap();
    const folderId = toNullableNumber(file.folderId);
    const folder = folderId === null ? undefined : foldersById.get(folderId);
    const uploaderId = toNullableNumber(file.uploaderId);
    let uploaderName: string | null = null;
    if (uploaderId !== null) {
      // 原始参数化 SQL 读取上传人姓名，避免文件模块依赖 auth 模块（tegg 模块循环依赖）
      const userResult = await rawQuery(this.SysFile, 'SELECT `name` FROM `sys_user` WHERE `id` = ? LIMIT 1', [
        uploaderId,
      ]);
      const rawName = userResult.rows?.[0]?.name;
      uploaderName = rawName === null || rawName === undefined ? null : String(rawName);
    }
    return this.toFileItem(file, folder?.name ?? '', buildFolderPath(folderId, foldersById), uploaderId, uploaderName);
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

  private async loadFoldersMap(): Promise<Map<number, SysFileFolder>> {
    const folders = (await this.SysFileFolder.find()).filter((folder) => !folder.isDeleted);
    return new Map(folders.map((folder) => [Number(folder.id), folder]));
  }

  private async getAllFolders(): Promise<SysFileFolder[]> {
    const folders = await this.SysFileFolder.find().order('sort', 'asc').order('id', 'asc');
    return folders.filter((folder) => !folder.isDeleted);
  }

  private async requireFolder(rawId: unknown): Promise<SysFileFolder> {
    const id = parsePathVariableId(rawId, '文件夹不存在');
    const folder = await this.SysFileFolder.findOne({ id });
    if (!folder || folder.isDeleted) {
      throw new ApiError(404, '文件夹不存在');
    }
    return folder;
  }

  private async requireActiveFile(rawId: unknown): Promise<SysFile> {
    const id = parsePathVariableId(rawId, '文件不存在或已删除');
    const file = await this.SysFile.findOne({ id });
    if (!file || file.isDeleted) {
      throw new ApiError(404, '文件不存在或已删除');
    }
    return file;
  }

  /** 校验父文件夹：null/undefined → 根级；其余必须是已存在的用户文件夹（归档只读） */
  private requireUserParentFolder(allFolders: SysFileFolder[], rawParentId: unknown): number | null {
    if (rawParentId === undefined || rawParentId === null) {
      return null;
    }
    const parentId = parsePositiveId(rawParentId, '上级文件夹不存在');
    const parent = allFolders.find((folder) => Number(folder.id) === parentId);
    if (!parent) {
      throw new ApiError(404, '上级文件夹不存在');
    }
    if (parent.kind !== 'user') {
      throw new ApiError(400, '归档文件夹只读');
    }
    return parentId;
  }

  private assertSiblingNameFree(
    allFolders: SysFileFolder[],
    name: string,
    parentId: number | null,
    excludeId: number | null,
  ): void {
    const conflict = allFolders.some(
      (folder) =>
        toNullableNumber(folder.parentId) === parentId && folder.name === name && Number(folder.id) !== excludeId,
    );
    if (conflict) {
      throw new ApiError(400, '同级目录下已存在同名文件夹');
    }
  }

  private async requireUserFolder(rawFolderId: unknown): Promise<SysFileFolder> {
    const folderId = parsePositiveId(rawFolderId, '请选择上传的文件夹');
    const folder = await this.SysFileFolder.findOne({ id: folderId });
    if (!folder || folder.isDeleted) {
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
    const rawRoot: SysFileFolder | null = await this.SysFileFolder.findOne({ name: rootName, parentId: null });
    const existingRoot = rawRoot && !rawRoot.isDeleted ? rawRoot : null;
    let current: SysFileFolder =
      existingRoot ??
      (await this.SysFileFolder.create({
        name: rootName,
        parentId: null,
        kind,
        sort: kind === 'system' ? 10 : 20,
        isDeleted: false,
      }));
    const segments = [String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate())];
    for (const segment of segments) {
      const parentId = Number(current.id);
      const rawChild: SysFileFolder | null = await this.SysFileFolder.findOne({ name: segment, parentId });
      const existingChild = rawChild && !rawChild.isDeleted ? rawChild : null;
      const child: SysFileFolder =
        existingChild ??
        (await this.SysFileFolder.create({ name: segment, parentId, kind, sort: 10, isDeleted: false }));
      current = child;
    }
    return current;
  }
}
