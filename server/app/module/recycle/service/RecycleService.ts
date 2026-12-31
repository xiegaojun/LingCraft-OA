import fsp from 'node:fs/promises';
import path from 'node:path';
import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isMissingTableError } from '../../../lib/db_errors.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { paginate, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { inPlaceholders, rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { parseTableSort, type TableSortInput, type TableSortResult } from '../../../lib/table_sort.ts';
import { bumpUserOptionsVersion } from '../../../lib/user_options_version.ts';
import { SysUser } from '../../auth/model/SysUser.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import { DashboardDef } from '../../dashboard/model/DashboardDef.ts';
import { SysDept } from '../../dept/model/SysDept.ts';
import { SysDeptLeader } from '../../dept/model/SysDeptLeader.ts';
import { SysUserDept } from '../../dept/model/SysUserDept.ts';
import { buildFolderPath } from '../../file/lib/folder-path.ts';
import { SysFile } from '../../file/model/SysFile.ts';
import { SysFileFolder } from '../../file/model/SysFileFolder.ts';
import { deriveRecordTitle } from '../../form/lib/record-title.ts';
import { IDENTIFIER_PATTERN, quoteIdentifier, type FormField } from '../../form/lib/schema.ts';
import { formatDateTime } from '../../form/lib/time.ts';
import { FormDef } from '../../form/model/FormDef.ts';
import { FormRecordService, type FormRecordItem } from '../../form/service/FormRecordService.ts';
import { FormService, type FormItem } from '../../form/service/FormService.ts';
import { FlowDef } from '../../flow/model/FlowDef.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import { SysRole } from '../../role/model/SysRole.ts';
import { SysRoleButton } from '../../role/model/SysRoleButton.ts';
import { SysRoleMenu } from '../../role/model/SysRoleMenu.ts';
import { SysUserRole } from '../../role/model/SysUserRole.ts';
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
  deletedBy: number | null;
  deletedByName: string | null;
  deletedAt: string | null;
}

/** 回收站文件页签条目：一个被删除的文件（所有拥有回收站菜单权限的用户可见） */
export interface RecycleFileItem {
  id: number;
  name: string;
  size: number;
  mime: string;
  /** 原文件夹仍存在（未软删）时为原文件夹 id；原文件夹已删除（恢复时回到根目录）时为 null */
  folderId: number | null;
  folderName: string;
  /** 原文件夹路径（从根到所在文件夹）；原文件夹已删除时为空数组 */
  folderPath: string[];
  deletedBy: number | null;
  deletedByName: string | null;
  deletedAt: string | null;
}

/** 回收站「内置应用」页签可管理的内置应用实体类型 */
export type BuiltinEntityType = 'user' | 'role' | 'dept' | 'menu' | 'form' | 'view' | 'flow' | 'dashboard' | 'folder';

/** 回收站「内置应用」页签条目 */
export interface RecycleBuiltinItem {
  type: BuiltinEntityType;
  /** 所属应用（内置应用名） */
  appName: string;
  /** 类型（用户/角色/部门/菜单/表单/视图/流程/看板/文件夹） */
  typeName: string;
  id: number;
  /** 名称：用户为「姓名（账号）」，其余为实体名称 */
  name: string;
  deletedBy: number | null;
  deletedByName: string | null;
  deletedAt: string | null;
}

export interface RecycleRestoreResult {
  restored: number;
}

export interface RecyclePurgeResult {
  purged: number;
}

const BUILTIN_TYPES: readonly BuiltinEntityType[] = [
  'user',
  'role',
  'dept',
  'menu',
  'form',
  'view',
  'flow',
  'dashboard',
  'folder',
];

const BUILTIN_TYPE_META: Record<BuiltinEntityType, { appName: string; typeName: string }> = {
  user: { appName: '用户管理', typeName: '用户' },
  role: { appName: '角色管理', typeName: '角色' },
  dept: { appName: '组织架构', typeName: '部门' },
  menu: { appName: '应用管理', typeName: '菜单' },
  form: { appName: '表单设计', typeName: '表单' },
  view: { appName: '视图设计', typeName: '视图' },
  flow: { appName: '流程设计', typeName: '流程' },
  dashboard: { appName: '看板设计', typeName: '看板' },
  folder: { appName: '文件管理', typeName: '文件夹' },
};

const BUILTIN_NOT_FOUND_MESSAGE = '回收站条目不存在';

/** 回收站列表默认排序字段：删除时间（最新删除在前，沿用既有默认顺序；回收站条目无 createdAt 列） */
const RECYCLE_DEFAULT_SORT_FIELD = 'deletedAt';

/** 回收站文件页签列排序白名单（ADR-0026）：逻辑字段 → 安全 SQL 列表达式 */
const RECYCLE_FILE_SORT_FIELDS: Readonly<Record<string, string>> = {
  id: '`f`.`id`',
  name: '`f`.`name`',
  size: '`f`.`size`',
  mime: '`f`.`mime`',
  deletedBy: "COALESCE(NULLIF(`u`.`name`, ''), `u`.`username`, '')",
  deletedAt: '`f`.`deleted_at`',
};

/** 回收站数据页签（内存聚合排序）白名单：仅逻辑字段名参与校验，SQL 表达式占位不执行 */
const RECYCLE_RECORD_SORT_FIELDS: Readonly<Record<string, string>> = {
  recordId: 'recordId',
  formName: 'formName',
  deletedBy: 'deletedBy',
  deletedAt: 'deletedAt',
};

/** 回收站内置应用页签（内存聚合排序）白名单：仅逻辑字段名参与校验，SQL 表达式占位不执行 */
const RECYCLE_BUILTIN_SORT_FIELDS: Readonly<Record<string, string>> = {
  id: 'id',
  name: 'name',
  deletedBy: 'deletedBy',
  deletedAt: 'deletedAt',
};

/** 内存排序用文本比较（按字符码点确定序，跨环境一致） */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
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

function parseBuiltinType(raw: unknown): BuiltinEntityType {
  if (typeof raw === 'string' && (BUILTIN_TYPES as readonly string[]).includes(raw)) {
    return raw as BuiltinEntityType;
  }
  throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
}

function nullableId(raw: unknown): number | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function toTimeOf(raw: unknown): number {
  return raw instanceof Date ? raw.getTime() : Date.parse(String(raw ?? '')) || 0;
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
 * 回收站服务（ADR-0019 / GLOSSARY：回收站展示并管理被删除的业务数据与内置应用数据）：
 * - 业务数据（表单业务记录，含草稿）按删除人隔离：仅删除人本人可见与操作（admin 不豁免）；
 * - 内置应用数据（用户、角色、部门、业务菜单、表单/视图/流程/看板定义、文件与文件夹）：
 *   所有拥有回收站菜单权限的用户可见，拥有恢复/彻底删除按钮权限者可操作任意删除人的条目（含全部恢复/全部删除）；
 * - 恢复：清除软删与删除人/删除时间；原上级/目标已删或仍在回收站时降级放行（部门变顶级、文件夹回根目录、菜单允许先恢复）；
 * - 彻底删除：业务记录物理删业务表行；文件删 sys_file 行与磁盘物理文件；内置实体物理删行并清理保留的关联关系
 *   （表单定义只删 form_def 元数据，绝不 DROP 业务表，沿用 ADR-0002）。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class RecycleService {
  @Inject()
  private readonly formRecordService: FormRecordService;

  @Inject()
  private readonly formService: FormService;

  /** 数据页签分页列表：当前账号删除的全部表单业务记录（跨表单、含草稿），默认按删除时间倒序，支持白名单列排序 */
  async listRecords(
    userId: number,
    query: ListQuery,
    sortInput: TableSortInput = {},
  ): Promise<ListPage<RecycleRecordItem>> {
    const sort = parseTableSort(sortInput, {
      fields: RECYCLE_RECORD_SORT_FIELDS,
      defaultField: RECYCLE_DEFAULT_SORT_FIELD,
    });
    const forms = await FormDef.find().unscoped;
    const appNamesByFormId = await this.loadAppNamesByFormId(forms);
    const deleterNames = await this.loadDeleterNames([userId]);
    const ownName = deleterNames.get(userId) ?? null;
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
        entries.push({
          item: {
            formId,
            formName,
            recordId,
            recordTitle: deriveRecordTitle(fields, row, recordId),
            appNames,
            deletedBy: nullableId(row.deleted_by) ?? userId,
            deletedByName: ownName,
            deletedAt: formatDateTime(rawDeletedAt),
          },
          time: toTimeOf(rawDeletedAt),
        });
      }
    }
    return paginate(
      this.sortRecordEntries(entries, sort).map((entry) => entry.item),
      query,
    );
  }

  /**
   * 数据页签内存排序：默认（deletedAt 倒序）沿用既有「删除时间倒序 + recordId 倒序」；
   * 显式排序按字段升/降序，同值按 recordId 同向稳定兜底。
   */
  private sortRecordEntries(
    entries: Array<{ item: RecycleRecordItem; time: number }>,
    sort: TableSortResult,
  ): Array<{ item: RecycleRecordItem; time: number }> {
    if (sort.isDefault) {
      return [...entries].sort((a, b) => b.time - a.time || b.item.recordId - a.item.recordId);
    }
    const direction = sort.order === 'asc' ? 1 : -1;
    return [...entries].sort((a, b) => {
      let result: number;
      if (sort.field === 'formName') {
        result = compareText(a.item.formName, b.item.formName);
      } else if (sort.field === 'deletedBy') {
        result = compareText(a.item.deletedByName ?? '', b.item.deletedByName ?? '');
      } else if (sort.field === 'recordId') {
        result = a.item.recordId - b.item.recordId;
      } else {
        result = a.time - b.time;
      }
      return result * direction || (a.item.recordId - b.item.recordId) * direction;
    });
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
   * 引用各表单的菜单名（应用名）：按菜单 id 升序返回全部引用该表单的未删除菜单名——
   * - 表单菜单：contentType=form 且 target 为该表单 id；
   * - 视图菜单：contentType=view 且其视图数据源包含该表单（单表单 / 组合多表单命中主表单或被关联表单）；
   *   自定义 API 数据源无法判定引用表单，不计入；已软删视图不计入；
   * - 看板/外链菜单的 target 是看板 id 或 URL，不计入（避免 target 数值巧合误关联）。
   */
  private async loadAppNamesByFormId(forms: FormDef[]): Promise<Map<number, string[]>> {
    const menus = (await SysMenu.find()).filter((menu) => !menu.isDeleted);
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
    const forms = await FormDef.find().unscoped;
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
    const forms = await FormDef.find().unscoped;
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

  /** 文件页签分页列表：全部已删除文件（内置应用数据，所有回收站可见者可见），默认按删除时间倒序，支持白名单列排序 */
  async listFiles(query: ListQuery, sortInput: TableSortInput = {}): Promise<ListPage<RecycleFileItem>> {
    const sort = parseTableSort(sortInput, {
      fields: RECYCLE_FILE_SORT_FIELDS,
      defaultField: RECYCLE_DEFAULT_SORT_FIELD,
      tiebreakers: ['`f`.`id`'],
    });
    const orderBySql = sort.orderBySql ?? '`f`.`deleted_at` DESC, `f`.`id` DESC';
    const countResult = await rawQuery(SysFile, 'SELECT COUNT(*) AS total FROM `sys_file` WHERE `is_deleted` = 1');
    const total = Number(rawQueryRows(countResult)[0]?.total ?? 0);
    const offset = (query.page - 1) * query.pageSize;
    const result = await rawQuery(
      SysFile,
      `SELECT f.id, f.name, f.size, f.mime, f.folder_id, f.deleted_by, f.deleted_at
       FROM \`sys_file\` f
       LEFT JOIN \`sys_user\` u ON u.id = f.deleted_by
       WHERE f.is_deleted = 1
       ORDER BY ${orderBySql}
       LIMIT ? OFFSET ?`,
      [query.pageSize, offset],
    );
    const rows = rawQueryRows(result);
    const folders = (await SysFileFolder.find()).filter((folder) => !folder.isDeleted);
    const foldersById = new Map(folders.map((folder) => [Number(folder.id), folder]));
    const deleterNames = await this.loadDeleterNames(rows.map((row) => nullableId(row.deleted_by)));
    const list = rows.map((row) => this.rowToRecycleFile(row, foldersById, deleterNames));
    return { list, total, page: query.page, pageSize: query.pageSize };
  }

  /** 恢复单个文件：取消软删并清空删除标记；原文件夹已软删/不存在则回到根目录 */
  async restoreFile(rawId: unknown): Promise<void> {
    const row = await this.requireDeletedFile(rawId);
    const nextFolderId = await this.existingFolderId(row.folder_id);
    await rawQuery(
      SysFile,
      'UPDATE `sys_file` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `folder_id` = ?, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
      [nextFolderId, Number(row.id)],
    );
  }

  /** 全部恢复：全部已删除文件取消软删并清空删除标记；原文件夹不存在者回到根目录 */
  async restoreAllFiles(): Promise<RecycleRestoreResult> {
    const rows = rawQueryRows(
      await rawQuery(SysFile, 'SELECT `id`, `folder_id` FROM `sys_file` WHERE `is_deleted` = 1'),
    );
    const folders = (await SysFileFolder.find()).filter((folder) => !folder.isDeleted);
    const folderIds = new Set(folders.map((folder) => Number(folder.id)));
    let restored = 0;
    for (const row of rows) {
      const rawFolderId = row.folder_id === null || row.folder_id === undefined ? null : Number(row.folder_id);
      const nextFolderId = rawFolderId !== null && folderIds.has(rawFolderId) ? rawFolderId : null;
      const result = await rawQuery(
        SysFile,
        'UPDATE `sys_file` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `folder_id` = ?, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
        [nextFolderId, Number(row.id)],
      );
      restored += Number(result.affectedRows ?? 0);
    }
    return { restored };
  }

  /** 彻底删除单个文件：物理删除磁盘物理文件与 sys_file 行（仅限文件存储目录内的 UUID 文件） */
  async purgeFile(rawId: unknown, storageDir: string): Promise<void> {
    const row = await this.requireDeletedFile(rawId);
    const absPath = resolveStoragePath(storageDir, String(row.storage_key ?? ''));
    if (absPath !== null) {
      try {
        await fsp.rm(absPath, { force: true });
      } catch {
        throw new ApiError(500, '删除文件失败，请稍后重试');
      }
    }
    await rawQuery(SysFile, 'DELETE FROM `sys_file` WHERE `id` = ? AND `is_deleted` = 1', [Number(row.id)]);
  }

  /** 全部彻底删除：逐个删除全部已删除文件的 sys_file 行与磁盘物理文件（物理文件删除失败者保留元数据行以便重试） */
  async purgeAllFiles(storageDir: string): Promise<RecyclePurgeResult> {
    const rows = rawQueryRows(
      await rawQuery(SysFile, 'SELECT `id`, `storage_key` FROM `sys_file` WHERE `is_deleted` = 1'),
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
      const result = await rawQuery(SysFile, 'DELETE FROM `sys_file` WHERE `id` = ? AND `is_deleted` = 1', [
        Number(row.id),
      ]);
      purged += Number(result.affectedRows ?? 0);
    }
    return { purged };
  }

  /** 内置应用页签分页列表：全部内置应用删除的实体（含历史无删除人记录），默认按删除时间倒序，支持白名单列排序 */
  async listBuiltin(query: ListQuery, sortInput: TableSortInput = {}): Promise<ListPage<RecycleBuiltinItem>> {
    const sort = parseTableSort(sortInput, {
      fields: RECYCLE_BUILTIN_SORT_FIELDS,
      defaultField: RECYCLE_DEFAULT_SORT_FIELD,
    });
    const items = await this.loadDeletedBuiltinItems(sort);
    return paginate(items, query);
  }

  /** 恢复单个内置应用实体（原上级/目标已删或仍在回收站时降级放行；文件夹同级重名阻止恢复） */
  async restoreBuiltin(rawType: unknown, rawId: unknown): Promise<void> {
    const type = parseBuiltinType(rawType);
    const id = parsePositiveId(rawId);
    if (id === null) {
      throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
    }
    await this.restoreBuiltinItem(type, id);
  }

  /** 彻底删除单个内置应用实体（物理删行并清理保留的关联关系；表单定义只删元数据不 DROP 业务表） */
  async purgeBuiltin(rawType: unknown, rawId: unknown): Promise<void> {
    const type = parseBuiltinType(rawType);
    const id = parsePositiveId(rawId);
    if (id === null) {
      throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
    }
    await this.purgeBuiltinItem(type, id);
  }

  /** 全部恢复内置应用数据（文件夹按 id 升序最后恢复；同级重名冲突文件夹跳过） */
  async restoreAllBuiltin(): Promise<RecycleRestoreResult> {
    const items = await this.loadDeletedBuiltinItems();
    const ordered = [...items].sort((a, b) => {
      if (a.type === 'folder' && b.type === 'folder') return a.id - b.id;
      if (a.type === 'folder') return 1;
      if (b.type === 'folder') return -1;
      return 0;
    });
    let restored = 0;
    for (const item of ordered) {
      try {
        await this.restoreBuiltinItem(item.type, item.id);
        restored += 1;
      } catch (error) {
        if (error instanceof ApiError && error.status === 400) {
          continue;
        }
        throw error;
      }
    }
    return { restored };
  }

  /** 全部彻底删除内置应用数据 */
  async purgeAllBuiltin(): Promise<RecyclePurgeResult> {
    const items = await this.loadDeletedBuiltinItems();
    let purged = 0;
    for (const item of items) {
      await this.purgeBuiltinItem(item.type, item.id);
      purged += 1;
    }
    return { purged };
  }

  /**
   * 查询全部已删除内置应用实体（含删除人姓名解析与规范化名称）：
   * 默认按既有「删除时间倒序 + 类型顺序 + id 倒序」；传入显式列排序时按字段升/降序（同值按 id 同向兜底）。
   */
  private async loadDeletedBuiltinItems(sort?: TableSortResult): Promise<RecycleBuiltinItem[]> {
    const raw: Array<{
      type: BuiltinEntityType;
      id: number;
      name: string;
      deletedBy: number | null;
      deletedAt: unknown;
    }> = [];
    const pushRows = (
      type: BuiltinEntityType,
      rows: Record<string, unknown>[],
      nameOf: (row: Record<string, unknown>) => string,
    ): void => {
      for (const row of rows) {
        raw.push({
          type,
          id: Number(row.id),
          name: nameOf(row),
          deletedBy: nullableId(row.deleted_by),
          deletedAt: row.deleted_at,
        });
      }
    };
    pushRows(
      'user',
      rawQueryRows(
        await rawQuery(
          SysUser,
          'SELECT id, name, username, deleted_by, deleted_at FROM `sys_user` WHERE is_deleted = 1',
        ),
      ),
      (row) => `${String(row.name ?? '')}（${String(row.username ?? '')}）`,
    );
    pushRows(
      'role',
      rawQueryRows(
        await rawQuery(SysRole, 'SELECT id, name, deleted_by, deleted_at FROM `sys_role` WHERE is_deleted = 1'),
      ),
      (row) => String(row.name ?? ''),
    );
    pushRows(
      'dept',
      rawQueryRows(
        await rawQuery(SysDept, 'SELECT id, name, deleted_by, deleted_at FROM `sys_dept` WHERE is_deleted = 1'),
      ),
      (row) => String(row.name ?? ''),
    );
    pushRows(
      'menu',
      rawQueryRows(
        await rawQuery(
          SysMenu,
          'SELECT id, name, deleted_by, deleted_at FROM `sys_menu` WHERE is_deleted = 1 AND is_builtin = 0',
        ),
      ),
      (row) => String(row.name ?? ''),
    );
    pushRows(
      'form',
      rawQueryRows(
        await rawQuery(FormDef, 'SELECT id, name, deleted_by, deleted_at FROM `form_def` WHERE is_deleted = 1'),
      ),
      (row) => String(row.name ?? ''),
    );
    pushRows(
      'view',
      rawQueryRows(
        await rawQuery(ViewDef, 'SELECT id, name, deleted_by, deleted_at FROM `view_def` WHERE is_deleted = 1'),
      ),
      (row) => String(row.name ?? ''),
    );
    pushRows(
      'flow',
      rawQueryRows(
        await rawQuery(FlowDef, 'SELECT id, name, deleted_by, deleted_at FROM `flow_def` WHERE is_deleted = 1'),
      ),
      (row) => String(row.name ?? ''),
    );
    pushRows(
      'dashboard',
      rawQueryRows(
        await rawQuery(
          DashboardDef,
          'SELECT id, name, deleted_by, deleted_at FROM `dashboard_def` WHERE is_deleted = 1',
        ),
      ),
      (row) => String(row.name ?? ''),
    );
    pushRows(
      'folder',
      rawQueryRows(
        await rawQuery(
          SysFileFolder,
          'SELECT id, name, deleted_by, deleted_at FROM `sys_file_folder` WHERE is_deleted = 1',
        ),
      ),
      (row) => String(row.name ?? ''),
    );
    if (raw.length === 0) {
      return [];
    }
    const deleterNames = await this.loadDeleterNames(raw.map((row) => row.deletedBy));
    const items: Array<{ item: RecycleBuiltinItem; time: number }> = raw.map((row) => {
      const meta = BUILTIN_TYPE_META[row.type];
      return {
        item: {
          type: row.type,
          appName: meta.appName,
          typeName: meta.typeName,
          id: row.id,
          name: row.name,
          deletedBy: row.deletedBy,
          deletedByName: row.deletedBy === null ? null : (deleterNames.get(row.deletedBy) ?? null),
          deletedAt: formatDateTime(row.deletedAt),
        },
        time: toTimeOf(row.deletedAt),
      };
    });
    const sorted =
      sort === undefined
        ? [...items].sort(
            (a, b) =>
              b.time - a.time ||
              BUILTIN_TYPES.indexOf(a.item.type) - BUILTIN_TYPES.indexOf(b.item.type) ||
              b.item.id - a.item.id,
          )
        : this.sortBuiltinEntries(items, sort);
    return sorted.map((entry) => entry.item);
  }

  /**
   * 内置应用页签内存排序：默认（deletedAt 倒序）沿用既有「删除时间倒序 + 类型顺序 + id 倒序」；
   * 显式排序按字段升/降序，同值按 id 同向稳定兜底。
   */
  private sortBuiltinEntries(
    entries: Array<{ item: RecycleBuiltinItem; time: number }>,
    sort: TableSortResult,
  ): Array<{ item: RecycleBuiltinItem; time: number }> {
    if (sort.isDefault) {
      return [...entries].sort(
        (a, b) =>
          b.time - a.time ||
          BUILTIN_TYPES.indexOf(a.item.type) - BUILTIN_TYPES.indexOf(b.item.type) ||
          b.item.id - a.item.id,
      );
    }
    const direction = sort.order === 'asc' ? 1 : -1;
    return [...entries].sort((a, b) => {
      let result: number;
      if (sort.field === 'id') {
        result = a.item.id - b.item.id;
      } else if (sort.field === 'name') {
        result = compareText(a.item.name, b.item.name);
      } else if (sort.field === 'deletedBy') {
        result = compareText(a.item.deletedByName ?? '', b.item.deletedByName ?? '');
      } else {
        result = a.time - b.time;
      }
      return result * direction || (a.item.id - b.item.id) * direction;
    });
  }

  /** 恢复单个内置应用实体（不存在或未删除一律 404） */
  private async restoreBuiltinItem(type: BuiltinEntityType, id: number): Promise<void> {
    switch (type) {
      case 'user': {
        const res = await rawQuery(
          SysUser,
          'UPDATE `sys_user` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
          [id],
        );
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        bumpUserOptionsVersion();
        return;
      }
      case 'role': {
        const res = await rawQuery(
          SysRole,
          'UPDATE `sys_role` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
          [id],
        );
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'dept': {
        const rows = rawQueryRows(
          await rawQuery(
            SysDept,
            'SELECT `id`, `parent_id` FROM `sys_dept` WHERE `id` = ? AND `is_deleted` = 1 LIMIT 1',
            [id],
          ),
        );
        if (rows.length === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        const nextParentId = await this.existingActiveDeptId(rows[0].parent_id);
        await rawQuery(
          SysDept,
          'UPDATE `sys_dept` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `parent_id` = ?, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
          [nextParentId, id],
        );
        bumpUserOptionsVersion();
        return;
      }
      case 'menu': {
        const res = await rawQuery(
          SysMenu,
          'UPDATE `sys_menu` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1 AND `is_builtin` = 0',
          [id],
        );
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'form': {
        const res = await rawQuery(
          FormDef,
          'UPDATE `form_def` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
          [id],
        );
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'view': {
        const res = await rawQuery(
          ViewDef,
          'UPDATE `view_def` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
          [id],
        );
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'flow': {
        const res = await rawQuery(
          FlowDef,
          'UPDATE `flow_def` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
          [id],
        );
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'dashboard': {
        const res = await rawQuery(
          DashboardDef,
          'UPDATE `dashboard_def` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
          [id],
        );
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'folder': {
        const rows = rawQueryRows(
          await rawQuery(
            SysFileFolder,
            'SELECT `id`, `name`, `parent_id` FROM `sys_file_folder` WHERE `id` = ? AND `is_deleted` = 1 LIMIT 1',
            [id],
          ),
        );
        if (rows.length === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        const nextParentId = await this.existingActiveFolderId(rows[0].parent_id);
        const conflictRows = rawQueryRows(
          await rawQuery(
            SysFileFolder,
            'SELECT `id` FROM `sys_file_folder` WHERE `parent_id` <=> ? AND `name` = ? AND `is_deleted` = 0 AND `id` <> ? LIMIT 1',
            [nextParentId, String(rows[0].name ?? ''), id],
          ),
        );
        if (conflictRows.length > 0) {
          throw new ApiError(400, `同级目录下已存在同名文件夹「${String(rows[0].name ?? '')}」，无法恢复`);
        }
        await rawQuery(
          SysFileFolder,
          'UPDATE `sys_file_folder` SET `is_deleted` = 0, `deleted_by` = NULL, `deleted_at` = NULL, `parent_id` = ?, `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 1',
          [nextParentId, id],
        );
        return;
      }
    }
  }

  /** 彻底删除单个内置应用实体（物理删行并清理保留的关联关系） */
  private async purgeBuiltinItem(type: BuiltinEntityType, id: number): Promise<void> {
    switch (type) {
      case 'user': {
        const rows = rawQueryRows(
          await rawQuery(SysUser, 'SELECT `id` FROM `sys_user` WHERE `id` = ? AND `is_deleted` = 1 LIMIT 1', [id]),
        );
        if (rows.length === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        const ledDeptRows = rawQueryRows(
          await rawQuery(SysDept, 'SELECT DISTINCT `id` FROM `sys_dept` WHERE `leader_id` = ?', [id]),
        );
        await rawQuery(SysUserRole, 'DELETE FROM `sys_user_role` WHERE `user_id` = ?', [id]);
        await rawQuery(SysUserDept, 'DELETE FROM `sys_user_dept` WHERE `user_id` = ?', [id]);
        await rawQuery(SysDeptLeader, 'DELETE FROM `sys_dept_leader` WHERE `user_id` = ?', [id]);
        for (const deptRow of ledDeptRows) {
          const deptId = Number(deptRow.id);
          const nextRows = rawQueryRows(
            await rawQuery(
              SysDeptLeader,
              `SELECT dl.user_id AS user_id FROM \`sys_dept_leader\` dl
               JOIN \`sys_user\` u ON u.id = dl.user_id AND u.is_deleted = 0
               WHERE dl.dept_id = ? ORDER BY dl.user_id ASC LIMIT 1`,
              [deptId],
            ),
          );
          const nextLeaderId = nextRows.length > 0 ? Number(nextRows[0].user_id) : null;
          await rawQuery(
            SysDept,
            'UPDATE `sys_dept` SET `leader_id` = ?, `updated_at` = NOW() WHERE `id` = ? AND `leader_id` = ?',
            [nextLeaderId, deptId, id],
          );
        }
        await rawQuery(SysUser, 'DELETE FROM `sys_user` WHERE `id` = ? AND `is_deleted` = 1', [id]);
        bumpUserOptionsVersion();
        return;
      }
      case 'role': {
        const rows = rawQueryRows(
          await rawQuery(SysRole, 'SELECT `id` FROM `sys_role` WHERE `id` = ? AND `is_deleted` = 1 LIMIT 1', [id]),
        );
        if (rows.length === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        await rawQuery(SysRoleMenu, 'DELETE FROM `sys_role_menu` WHERE `role_id` = ?', [id]);
        await rawQuery(SysRoleButton, 'DELETE FROM `sys_role_button` WHERE `role_id` = ?', [id]);
        await rawQuery(SysUserRole, 'DELETE FROM `sys_user_role` WHERE `role_id` = ?', [id]);
        await rawQuery(SysRole, 'DELETE FROM `sys_role` WHERE `id` = ? AND `is_deleted` = 1', [id]);
        return;
      }
      case 'dept': {
        const rows = rawQueryRows(
          await rawQuery(SysDept, 'SELECT `id` FROM `sys_dept` WHERE `id` = ? AND `is_deleted` = 1 LIMIT 1', [id]),
        );
        if (rows.length === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        await rawQuery(SysUserDept, 'DELETE FROM `sys_user_dept` WHERE `dept_id` = ?', [id]);
        await rawQuery(SysDeptLeader, 'DELETE FROM `sys_dept_leader` WHERE `dept_id` = ?', [id]);
        await rawQuery(SysUser, 'UPDATE `sys_user` SET `dept_id` = NULL, `updated_at` = NOW() WHERE `dept_id` = ?', [
          id,
        ]);
        await rawQuery(SysDept, 'DELETE FROM `sys_dept` WHERE `id` = ? AND `is_deleted` = 1', [id]);
        bumpUserOptionsVersion();
        return;
      }
      case 'menu': {
        const rows = rawQueryRows(
          await rawQuery(
            SysMenu,
            'SELECT `id` FROM `sys_menu` WHERE `id` = ? AND `is_deleted` = 1 AND `is_builtin` = 0 LIMIT 1',
            [id],
          ),
        );
        if (rows.length === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        const menuConfigs = await SysMenuButton.find({ ownerType: 'menu', ownerId: id });
        const buttons = await SysButton.find({ menuId: id });
        const removedConfigIds = new Set<number>(menuConfigs.map((config) => Number(config.id)));
        for (const button of buttons) {
          const buttonConfigs = await SysMenuButton.find({ buttonId: Number(button.id) });
          for (const config of buttonConfigs) {
            removedConfigIds.add(Number(config.id));
          }
        }
        for (const configId of removedConfigIds) {
          await SysRoleButton.remove({ configId }, true);
        }
        for (const button of buttons) {
          await SysMenuButton.remove({ buttonId: Number(button.id) }, true);
          await SysRoleButton.remove({ buttonId: Number(button.id) }, true);
        }
        await SysMenuButton.remove({ ownerType: 'menu', ownerId: id }, true);
        await SysRoleMenu.remove({ menuId: id }, true);
        await SysButton.remove({ menuId: id }, true);
        await rawQuery(SysMenu, 'DELETE FROM `sys_menu` WHERE `id` = ? AND `is_deleted` = 1', [id]);
        return;
      }
      case 'form': {
        const res = await rawQuery(FormDef, 'DELETE FROM `form_def` WHERE `id` = ? AND `is_deleted` = 1', [id]);
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'view': {
        const res = await rawQuery(ViewDef, 'DELETE FROM `view_def` WHERE `id` = ? AND `is_deleted` = 1', [id]);
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'flow': {
        const res = await rawQuery(FlowDef, 'DELETE FROM `flow_def` WHERE `id` = ? AND `is_deleted` = 1', [id]);
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'dashboard': {
        const res = await rawQuery(DashboardDef, 'DELETE FROM `dashboard_def` WHERE `id` = ? AND `is_deleted` = 1', [
          id,
        ]);
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
      case 'folder': {
        const res = await rawQuery(SysFileFolder, 'DELETE FROM `sys_file_folder` WHERE `id` = ? AND `is_deleted` = 1', [
          id,
        ]);
        if (Number(res.affectedRows ?? 0) === 0) {
          throw new ApiError(404, BUILTIN_NOT_FOUND_MESSAGE);
        }
        return;
      }
    }
  }

  /** 按 id 集合解析删除人姓名（包含已软删用户；姓名缺失回退账号名） */
  private async loadDeleterNames(ids: Array<number | null>): Promise<Map<number, string>> {
    const unique = [...new Set(ids.filter((id): id is number => id !== null && Number.isInteger(id) && id > 0))];
    if (unique.length === 0) {
      return new Map();
    }
    const rows = rawQueryRows(
      await rawQuery(
        SysUser,
        `SELECT id, name, username FROM \`sys_user\` WHERE id IN (${inPlaceholders(unique)})`,
        unique,
      ),
    );
    return new Map(rows.map((row) => [Number(row.id), String(row.name || row.username || '')]));
  }

  /** 按 id 查找已删除文件（任意删除人；不存在或未删除一律 404） */
  private async requireDeletedFile(rawId: unknown): Promise<Record<string, unknown>> {
    const fileId = parsePositiveId(rawId);
    if (fileId === null) {
      throw new ApiError(404, '文件不存在');
    }
    const rows = rawQueryRows(
      await rawQuery(
        SysFile,
        'SELECT `id`, `folder_id`, `storage_key` FROM `sys_file` WHERE `id` = ? AND `is_deleted` = 1 LIMIT 1',
        [fileId],
      ),
    );
    if (rows.length === 0) {
      throw new ApiError(404, '文件不存在');
    }
    return rows[0];
  }

  /** 原文件夹存在且未软删则返回其 id，否则返回 null（恢复时回到根目录） */
  private async existingFolderId(raw: unknown): Promise<number | null> {
    if (raw === null || raw === undefined) {
      return null;
    }
    const folderId = Number(raw);
    if (!Number.isSafeInteger(folderId) || folderId <= 0) {
      return null;
    }
    const folder = await SysFileFolder.findOne({ id: folderId });
    return folder && !folder.isDeleted ? folderId : null;
  }

  /** 原上级部门存在且未软删则返回其 id，否则返回 null（恢复为顶级部门） */
  private async existingActiveDeptId(raw: unknown): Promise<number | null> {
    if (raw === null || raw === undefined) {
      return null;
    }
    const deptId = Number(raw);
    if (!Number.isSafeInteger(deptId) || deptId <= 0) {
      return null;
    }
    const dept = await SysDept.findOne({ id: deptId });
    return dept && !dept.isDeleted ? deptId : null;
  }

  /** 原上级文件夹存在、未软删且为用户文件夹则恢复原位，否则回到根级（null） */
  private async existingActiveFolderId(raw: unknown): Promise<number | null> {
    if (raw === null || raw === undefined) {
      return null;
    }
    const folderId = Number(raw);
    if (!Number.isSafeInteger(folderId) || folderId <= 0) {
      return null;
    }
    const folder = await SysFileFolder.findOne({ id: folderId });
    return folder && !folder.isDeleted && folder.kind === 'user' ? folderId : null;
  }

  private rowToRecycleFile(
    row: Record<string, unknown>,
    foldersById: Map<number, SysFileFolder>,
    deleterNames: Map<number, string>,
  ): RecycleFileItem {
    const rawFolderId = row.folder_id === null || row.folder_id === undefined ? null : Number(row.folder_id);
    const folder = rawFolderId === null ? undefined : foldersById.get(rawFolderId);
    const folderId = folder ? rawFolderId : null;
    const deletedBy = nullableId(row.deleted_by);
    return {
      id: Number(row.id),
      name: String(row.name),
      size: Number(row.size),
      mime: String(row.mime),
      folderId,
      folderName: folder?.name ?? '',
      folderPath: buildFolderPath(folderId, foldersById),
      deletedBy,
      deletedByName: deletedBy === null ? null : (deleterNames.get(deletedBy) ?? null),
      deletedAt: formatDateTime(row.deleted_at),
    };
  }

  /** 单条记录写操作（恢复/彻底删除）的所属表单解析：表单不存在或表名非法一律 404 */
  private async requireRecordForm(rawFormId: unknown): Promise<{ id: number; tableName: string }> {
    const formId = parsePositiveId(rawFormId);
    if (formId === null) {
      throw new ApiError(404, '记录不存在');
    }
    const form = await FormDef.find({ id: formId }).unscoped.first;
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
