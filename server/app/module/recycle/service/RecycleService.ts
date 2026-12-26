import fsp from 'node:fs/promises';
import path from 'node:path';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isMissingTableError } from '../../../lib/db_errors.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { paginate, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { buildFolderPath } from '../../file/lib/folder-path.ts';
import { SysFile } from '../../file/model/SysFile.ts';
import { SysFileFolder } from '../../file/model/SysFileFolder.ts';
import { deriveRecordTitle } from '../../form/lib/record-title.ts';
import { IDENTIFIER_PATTERN, quoteIdentifier, type FormField } from '../../form/lib/schema.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { FormRecordService, type FormRecordItem } from '../../form/service/FormRecordService.ts';
import { FormService, type FormItem } from '../../form/service/FormService.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { parseViewJoins, type ViewJoin } from '../../view/lib/view-schema.ts';
import { ViewDef } from '../../view/model/ViewDef.ts';

/** 回收站数据页签条目：当前账号删除的一条表单业务记录（含草稿记录） */
export interface RecycleRecordItem {
  formId: number;
  formName: string;
  recordId: number;
  /** 记录标识：按关联表单标题推导规则（首字段文本/选项/数字日期/流水号，缺省「记录 #<id>」） */
  recordTitle: string;
  /**
   * 应用名：引用该表单的菜单名（按菜单 id 升序，多个菜单全部返回）——
   * 表单菜单（contentType=form 且 target 为该表单 id）与视图菜单（contentType=view 且其视图数据源包含该表单）。
   * 无任何菜单引用时为空数组（前端显示「—」）。
   */
  appNames: string[];
  deletedAt: string | null;
}

/** 回收站文件页签条目：当前账号删除的一个文件 */
export interface RecycleFileItem {
  id: number;
  name: string;
  size: number;
  mime: string;
  /** 原文件夹仍存在时为原文件夹 id；原文件夹已删除（恢复时回到根目录）时为 null */
  folderId: number | null;
  folderName: string;
  /** 原文件夹路径（从根到所在文件夹）；原文件夹已删除时为空数组 */
  folderPath: string[];
  deletedAt: string | null;
}

export interface RecycleRestoreResult {
  restored: number;
}

export interface RecyclePurgeResult {
  purged: number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parsePositiveId(raw: unknown): number | null {
  const text =
    typeof raw === 'number'
      ? String(raw)
      : typeof raw === 'bigint'
        ? raw.toString()
        : typeof raw === 'string'
          ? raw.trim()
          : '';
  if (!/^\d+$/.test(text)) {
    return null;
  }
  const value = Number(text);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * 视图数据源引用的表单 id（去重）：
 * - single：主表单；
 * - join：主表单 + 显式关联（joins 非空）的被关联表单；旧版组合视图（joins 为空）经主表单关联表单字段自动 JOIN，
 *   计入未隐藏且已配置目标表单的关联字段的目标表单；
 * - api：自定义 API 数据源无法判定引用表单，返回空数组。
 * 关联关系配置损坏（无法解析）时按无法判定处理，整视图不计入，避免误导性应用名。
 */
function resolveViewSourceFormIds(view: ViewDef, fieldsByFormId: Map<number, FormField[]>): number[] {
  const sourceType = view.sourceType === 'api' ? 'api' : view.sourceType === 'join' ? 'join' : 'single';
  if (sourceType === 'api') {
    return [];
  }
  const formIds = new Set<number>();
  const mainFormId = parsePositiveId(view.formId);
  if (mainFormId !== null) {
    formIds.add(mainFormId);
  }
  if (sourceType === 'join') {
    let joins: ViewJoin[];
    try {
      joins = parseViewJoins(readJsonArray(view.joins as unknown));
    } catch {
      return [];
    }
    if (joins.length > 0) {
      for (const join of joins) {
        const joinedFormId = parsePositiveId(join.formId);
        if (joinedFormId !== null) {
          formIds.add(joinedFormId);
        }
      }
    } else if (mainFormId !== null) {
      for (const field of fieldsByFormId.get(mainFormId) ?? []) {
        if (field.type !== 'relation' || field.hidden) {
          continue;
        }
        const targetFormId = parsePositiveId(field.targetFormId);
        if (targetFormId !== null) {
          formIds.add(targetFormId);
        }
      }
    }
  }
  return [...formIds];
}

/**
 * 解析物理文件绝对路径（彻底删除文件时清理磁盘文件）：
 * storageKey 必须为文件域随机 UUID 且解析结果必须直接位于文件存储目录内（防目录穿越）；不满足返回 null。
 */
export function resolveStoragePath(storageDir: string, storageKey: string): string | null {
  if (!UUID_PATTERN.test(storageKey)) {
    return null;
  }
  const rootDir = path.resolve(storageDir);
  const absPath = path.resolve(rootDir, storageKey);
  if (path.dirname(absPath) !== rootDir) {
    return null;
  }
  return absPath;
}

/**
 * 回收站服务（GLOSSARY: 回收站是内置应用，展示并管理当前用户本人删除的表单业务记录与文件）：
 * - 按删除人隔离：仅列出/操作 deleted_by 为当前账号的软删记录与文件（admin 同样只看自己删除的）；
 * - 恢复：业务记录置 is_deleted = 0 并清空 deleted_by/deleted_at；文件同上，原文件夹已删除则回到根目录（folder_id 置空）；
 * - 彻底删除：业务记录物理 DELETE 业务表行；文件删除 sys_file 行并删除磁盘物理文件（仅限文件存储目录内的 UUID 文件）；
 * - 系统配置实体（用户/角色/部门/菜单/表单/视图/流程/看板/文件夹本身）不进入回收站。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class RecycleService {
  @Inject()
  private readonly formRecordService: FormRecordService;

  @Inject()
  private readonly formService: FormService;

  /** 数据页签分页列表：当前账号删除的全部表单业务记录（跨表单、含草稿），按删除时间倒序 */
  async listRecords(userId: number, query: ListQuery): Promise<ListPage<RecycleRecordItem>> {
    const forms = await FormDef.find();
    const appNamesByFormId = await this.loadAppNamesByFormId(forms);
    const entries: Array<{ item: RecycleRecordItem; time: number }> = [];
    for (const form of forms) {
      const tableName = String(form.tableName ?? '');
      if (!IDENTIFIER_PATTERN.test(tableName)) {
        continue;
      }
      let rows: Record<string, unknown>[];
      try {
        const result = await rawQuery(
          FormDef,
          `SELECT * FROM ${quoteIdentifier(tableName)} WHERE is_deleted = 1 AND deleted_by = ?`,
          [userId],
        );
        rows = rawQueryRows(result);
      } catch (error) {
        if (isMissingTableError(error)) {
          continue;
        }
        throw error;
      }
      if (rows.length === 0) {
        continue;
      }
      const fields = Array.isArray(form.fields) ? form.fields : [];
      const formId = Number(form.id);
      const formName = String(form.name ?? '');
      const appNames = appNamesByFormId.get(formId) ?? [];
      for (const row of rows) {
        const recordId = Number(row.id);
        const rawDeletedAt = row.deleted_at;
        const time =
          rawDeletedAt instanceof Date ? rawDeletedAt.getTime() : Date.parse(String(rawDeletedAt ?? '')) || 0;
        entries.push({
          item: {
            formId,
            formName,
            recordId,
            recordTitle: deriveRecordTitle(fields, row, recordId),
            appNames,
            deletedAt: formatDateTime(rawDeletedAt),
          },
          time,
        });
      }
    }
    entries.sort((a, b) => b.time - a.time || b.item.recordId - a.item.recordId);
    return paginate(
      entries.map((entry) => entry.item),
      query,
    );
  }

  /**
   * 已删除记录详情（数据页签「查看」只读详情）：
   * 仅返回当前账号本人删除的软删记录（is_deleted = 1 且 deleted_by = 当前账号，admin 不豁免）；
   * 未删除、他人删除或不存在一律 404，不泄漏他人删除的记录。字段值与系统字段解析复用表单记录服务。
   */
  async getDeletedRecord(rawFormId: unknown, rawRecordId: unknown, userId: number): Promise<FormRecordItem> {
    return this.formRecordService.getDeletedRecord(rawFormId, rawRecordId, userId);
  }

  /**
   * 已删记录「查看」用的表单定义（票 #98）：含已软删的表单定义——定义被软删后其已删记录仍需可查看，
   * 普通定义接口（/api/forms/:id）对软删定义 404 且对无表单设计/表单菜单权限的账号 403。
   * 隔离口径不放宽：仅当当前账号在该表单下存在本人删除的软删记录（is_deleted = 1 且 deleted_by = 当前账号，
   * admin 不豁免）时才返回定义，否则一律 404「记录不存在」，不泄漏他人表单定义。
   */
  async getFormDefinition(rawFormId: unknown, userId: number): Promise<FormItem> {
    const form = await this.formService.getFormIncludingDeleted(rawFormId);
    const tableName = String(form.tableName ?? '');
    if (!IDENTIFIER_PATTERN.test(tableName)) {
      throw new ApiError(404, '记录不存在');
    }
    let rows: Record<string, unknown>[];
    try {
      const result = await rawQuery(
        FormDef,
        `SELECT id FROM ${quoteIdentifier(tableName)} WHERE is_deleted = 1 AND deleted_by = ? LIMIT 1`,
        [userId],
      );
      rows = rawQueryRows(result);
    } catch (error) {
      if (isMissingTableError(error)) {
        throw new ApiError(404, '记录不存在');
      }
      throw error;
    }
    if (rows.length === 0) {
      throw new ApiError(404, '记录不存在');
    }
    return this.formService.toFormDetail(form);
  }

  /**
   * 引用各表单的菜单名（应用名）：按菜单 id 升序返回全部引用该表单的菜单名——
   * - 表单菜单：contentType=form 且 target 为该表单 id；
   * - 视图菜单：contentType=view 且其视图数据源包含该表单（单表单 / 组合多表单命中主表单或被关联表单）；
   *   自定义 API 数据源无法判定引用表单，不计入；已软删视图不计入；
   * - 看板/外链菜单的 target 是看板 id 或 URL，不计入（避免 target 数值巧合误关联）。
   */
  private async loadAppNamesByFormId(forms: FormDef[]): Promise<Map<number, string[]>> {
    const menus = await SysMenu.find();
    const byFormId = new Map<number, string[]>();
    const refs: Array<{ id: number; name: string; formIds: number[] }> = [];
    for (const menu of menus) {
      if (menu.contentType !== 'form') {
        continue;
      }
      const targetFormId = parsePositiveId(menu.target);
      if (targetFormId === null) {
        continue;
      }
      refs.push({ id: Number(menu.id), name: String(menu.name ?? ''), formIds: [targetFormId] });
    }

    const viewMenuTargets = menus
      .filter((menu) => menu.contentType === 'view')
      .map((menu) => ({ id: Number(menu.id), name: String(menu.name ?? ''), viewId: parsePositiveId(menu.target) }))
      .filter((menu): menu is { id: number; name: string; viewId: number } => menu.viewId !== null);
    if (viewMenuTargets.length > 0) {
      const views = await ViewDef.find();
      const viewById = new Map(views.filter((view) => !view.isDeleted).map((view) => [Number(view.id), view]));
      const fieldsByFormId = new Map(
        forms.map((form) => [Number(form.id), Array.isArray(form.fields) ? form.fields : []]),
      );
      for (const menu of viewMenuTargets) {
        const view = viewById.get(menu.viewId);
        if (!view) {
          continue;
        }
        const formIds = resolveViewSourceFormIds(view, fieldsByFormId);
        if (formIds.length === 0) {
          continue;
        }
        refs.push({ id: menu.id, name: menu.name, formIds });
      }
    }

    refs.sort((a, b) => a.id - b.id);
    for (const ref of refs) {
      for (const formId of ref.formIds) {
        const names = byFormId.get(formId) ?? [];
        names.push(ref.name);
        byFormId.set(formId, names);
      }
    }
    return byFormId;
  }

  /** 恢复当前账号删除的单条业务记录（取消软删并清空删除标记）；非本人删除或不存在返回 404 */
  async restoreRecord(rawFormId: unknown, rawRecordId: unknown, userId: number): Promise<void> {
    const form = await this.requireRecordForm(rawFormId);
    const recordId = parsePositiveId(rawRecordId);
    if (recordId === null) {
      throw new ApiError(404, '记录不存在');
    }
    const affected = await this.runRecordWrite(
      `UPDATE ${quoteIdentifier(form.tableName)} SET is_deleted = 0, deleted_by = NULL, deleted_at = NULL, updated_by = ?, updated_at = NOW() WHERE id = ? AND is_deleted = 1 AND deleted_by = ?`,
      [userId, recordId, userId],
    );
    if (affected === 0) {
      throw new ApiError(404, '记录不存在');
    }
  }

  /** 彻底删除当前账号删除的单条业务记录（物理 DELETE 业务表行）；非本人删除或不存在返回 404 */
  async purgeRecord(rawFormId: unknown, rawRecordId: unknown, userId: number): Promise<void> {
    const form = await this.requireRecordForm(rawFormId);
    const recordId = parsePositiveId(rawRecordId);
    if (recordId === null) {
      throw new ApiError(404, '记录不存在');
    }
    const affected = await this.runRecordWrite(
      `DELETE FROM ${quoteIdentifier(form.tableName)} WHERE id = ? AND is_deleted = 1 AND deleted_by = ?`,
      [recordId, userId],
    );
    if (affected === 0) {
      throw new ApiError(404, '记录不存在');
    }
  }

  /** 全部恢复：当前账号删除的全部表单业务记录（跨表单）取消软删并清空删除标记 */
  async restoreAllRecords(userId: number): Promise<RecycleRestoreResult> {
    const forms = await FormDef.find();
    let restored = 0;
    for (const form of forms) {
      const tableName = String(form.tableName ?? '');
      if (!IDENTIFIER_PATTERN.test(tableName)) {
        continue;
      }
      try {
        const result = await rawQuery(
          FormDef,
          `UPDATE ${quoteIdentifier(tableName)} SET is_deleted = 0, deleted_by = NULL, deleted_at = NULL, updated_by = ?, updated_at = NOW() WHERE is_deleted = 1 AND deleted_by = ?`,
          [userId, userId],
        );
        restored += Number(result.affectedRows ?? 0);
      } catch (error) {
        if (isMissingTableError(error)) {
          continue;
        }
        throw error;
      }
    }
    return { restored };
  }

  /** 全部彻底删除：物理 DELETE 当前账号删除的全部表单业务记录（跨表单） */
  async purgeAllRecords(userId: number): Promise<RecyclePurgeResult> {
    const forms = await FormDef.find();
    let purged = 0;
    for (const form of forms) {
      const tableName = String(form.tableName ?? '');
      if (!IDENTIFIER_PATTERN.test(tableName)) {
        continue;
      }
      try {
        const result = await rawQuery(
          FormDef,
          `DELETE FROM ${quoteIdentifier(tableName)} WHERE is_deleted = 1 AND deleted_by = ?`,
          [userId],
        );
        purged += Number(result.affectedRows ?? 0);
      } catch (error) {
        if (isMissingTableError(error)) {
          continue;
        }
        throw error;
      }
    }
    return { purged };
  }

  /** 文件页签分页列表：当前账号删除的全部文件，按删除时间倒序；含原文件夹路径（原文件夹已删除时为空） */
  async listFiles(userId: number, query: ListQuery): Promise<ListPage<RecycleFileItem>> {
    const countResult = await rawQuery(
      SysFile,
      'SELECT COUNT(*) AS total FROM `sys_file` WHERE `is_deleted` = 1 AND `deleted_by` = ?',
      [userId],
    );
    const total = Number(rawQueryRows(countResult)[0]?.total ?? 0);
    const offset = (query.page - 1) * query.pageSize;
    const result = await rawQuery(
      SysFile,
      `SELECT id, name, size, mime, folder_id, deleted_at FROM \`sys_file\`
       WHERE is_deleted = 1 AND deleted_by = ?
       ORDER BY deleted_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [userId, query.pageSize, offset],
    );
    const folders = await SysFileFolder.find();
    const foldersById = new Map(folders.map((folder) => [Number(folder.id), folder]));
    const list = rawQueryRows(result).map((row) => this.rowToRecycleFile(row, foldersById));
    return { list, total, page: query.page, pageSize: query.pageSize };
  }

  /** 恢复当前账号删除的单个文件：取消软删并清空删除标记；原文件夹已删除（或不存在）则回到根目录（folder_id 置空） */
  async restoreFile(rawId: unknown, userId: number): Promise<void> {
    const row = await this.requireDeletedFile(rawId, userId);
    const nextFolderId = await this.existingFolderId(row.folder_id);
    await rawQuery(
      SysFile,
      'UPDATE `sys_file` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `folder_id` = ?, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1 AND `deleted_by` = ?',
      [nextFolderId, Number(row.id), userId],
    );
  }

  /** 全部恢复：当前账号删除的全部文件取消软删并清空删除标记；原文件夹不存在者回到根目录 */
  async restoreAllFiles(userId: number): Promise<RecycleRestoreResult> {
    const rows = rawQueryRows(
      await rawQuery(SysFile, 'SELECT `id`, `folder_id` FROM `sys_file` WHERE `is_deleted` = 1 AND `deleted_by` = ?', [
        userId,
      ]),
    );
    const folders = await SysFileFolder.find();
    const folderIds = new Set(folders.map((folder) => Number(folder.id)));
    let restored = 0;
    for (const row of rows) {
      const rawFolderId = row.folder_id === null || row.folder_id === undefined ? null : Number(row.folder_id);
      const nextFolderId = rawFolderId !== null && folderIds.has(rawFolderId) ? rawFolderId : null;
      const result = await rawQuery(
        SysFile,
        'UPDATE `sys_file` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `folder_id` = ?, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1 AND `deleted_by` = ?',
        [nextFolderId, Number(row.id), userId],
      );
      restored += Number(result.affectedRows ?? 0);
    }
    return { restored };
  }

  /** 彻底删除当前账号删除的单个文件：删除 sys_file 行并删除磁盘物理文件（仅文件存储目录内的 UUID 文件） */
  async purgeFile(rawId: unknown, userId: number, storageDir: string): Promise<void> {
    const row = await this.requireDeletedFile(rawId, userId);
    const absPath = resolveStoragePath(storageDir, String(row.storage_key ?? ''));
    if (absPath !== null) {
      try {
        await fsp.rm(absPath, { force: true });
      } catch {
        throw new ApiError(500, '删除文件失败，请稍后重试');
      }
    }
    await rawQuery(SysFile, 'DELETE FROM `sys_file` WHERE `id` = ? AND `is_deleted` = 1 AND `deleted_by` = ?', [
      Number(row.id),
      userId,
    ]);
  }

  /** 全部彻底删除：逐个删除当前账号删除的文件的 sys_file 行与磁盘物理文件（物理文件删除失败者保留元数据行以便重试） */
  async purgeAllFiles(userId: number, storageDir: string): Promise<RecyclePurgeResult> {
    const rows = rawQueryRows(
      await rawQuery(
        SysFile,
        'SELECT `id`, `storage_key` FROM `sys_file` WHERE `is_deleted` = 1 AND `deleted_by` = ?',
        [userId],
      ),
    );
    let purged = 0;
    for (const row of rows) {
      const absPath = resolveStoragePath(storageDir, String(row.storage_key ?? ''));
      if (absPath !== null) {
        try {
          await fsp.rm(absPath, { force: true });
        } catch {
          continue;
        }
      }
      const result = await rawQuery(
        SysFile,
        'DELETE FROM `sys_file` WHERE `id` = ? AND `is_deleted` = 1 AND `deleted_by` = ?',
        [Number(row.id), userId],
      );
      purged += Number(result.affectedRows ?? 0);
    }
    return { purged };
  }

  /** 按 id 查找当前账号删除的文件（删除人为他人或不存在/未删除一律 404） */
  private async requireDeletedFile(rawId: unknown, userId: number): Promise<Record<string, unknown>> {
    const fileId = parsePositiveId(rawId);
    if (fileId === null) {
      throw new ApiError(404, '文件不存在');
    }
    const rows = rawQueryRows(
      await rawQuery(
        SysFile,
        'SELECT `id`, `folder_id`, `storage_key` FROM `sys_file` WHERE `id` = ? AND `is_deleted` = 1 AND `deleted_by` = ? LIMIT 1',
        [fileId, userId],
      ),
    );
    if (rows.length === 0) {
      throw new ApiError(404, '文件不存在');
    }
    return rows[0];
  }

  /** 原文件夹存在则返回其 id，否则返回 null（恢复时回到根目录） */
  private async existingFolderId(raw: unknown): Promise<number | null> {
    if (raw === null || raw === undefined) {
      return null;
    }
    const folderId = Number(raw);
    if (!Number.isSafeInteger(folderId) || folderId <= 0) {
      return null;
    }
    const folder = await SysFileFolder.findOne({ id: folderId });
    return folder ? folderId : null;
  }

  private rowToRecycleFile(row: Record<string, unknown>, foldersById: Map<number, SysFileFolder>): RecycleFileItem {
    const rawFolderId = row.folder_id === null || row.folder_id === undefined ? null : Number(row.folder_id);
    const folder = rawFolderId === null ? undefined : foldersById.get(rawFolderId);
    const folderId = folder ? rawFolderId : null;
    return {
      id: Number(row.id),
      name: String(row.name),
      size: Number(row.size),
      mime: String(row.mime),
      folderId,
      folderName: folder?.name ?? '',
      folderPath: buildFolderPath(folderId, foldersById),
      deletedAt: formatDateTime(row.deleted_at),
    };
  }

  /** 单条记录写操作（恢复/彻底删除）的所属表单解析：表单不存在或表名非法一律 404 */
  private async requireRecordForm(rawFormId: unknown): Promise<{ id: number; tableName: string }> {
    const formId = parsePositiveId(rawFormId);
    if (formId === null) {
      throw new ApiError(404, '记录不存在');
    }
    const form = await FormDef.findOne({ id: formId });
    const tableName = form ? String(form.tableName ?? '') : '';
    if (!form || !IDENTIFIER_PATTERN.test(tableName)) {
      throw new ApiError(404, '记录不存在');
    }
    return { id: formId, tableName };
  }

  /** 执行单条记录写操作并返回受影响行数（业务表缺失按 404 处理） */
  private async runRecordWrite(sql: string, params: unknown[]): Promise<number> {
    try {
      const result = await rawQuery(FormDef, sql, params);
      return Number(result.affectedRows ?? 0);
    } catch (error) {
      if (isMissingTableError(error)) {
        throw new ApiError(404, '记录不存在');
      }
      throw error;
    }
  }
}
