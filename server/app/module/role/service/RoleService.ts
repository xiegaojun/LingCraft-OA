import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import { isDuplicateKeyError } from '../../../lib/db_errors.ts';
import { parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { rawQuery, rawQueryRows } from '../../../lib/raw_query.ts';
import { parseTableSort, type TableSortInput, type TableSortOrder } from '../../../lib/table_sort.ts';
import { requireObject } from '../../../lib/validation.ts';
import { SysButton, type ButtonPosition, type ButtonType } from '../../button/model/SysButton.ts';
import { SysMenuButton } from '../../button/model/SysMenuButton.ts';
import {
  effectiveButtonCode,
  resolveButtonConfigGrants,
  resolveLegacyButtonGrants,
  standardButtonAction,
  type ButtonGrantDescriptor,
} from '../../perm/service/button_grants.ts';
import { SysMenu, type MenuContentType, type MenuIconType } from '../../menu/model/SysMenu.ts';
import { SysRole } from '../model/SysRole.ts';
import { SysRoleButton } from '../model/SysRoleButton.ts';
import { SysRoleMenu } from '../model/SysRoleMenu.ts';
import { SysUserRole } from '../model/SysUserRole.ts';

/** 角色（列表/详情项）：名称、备注、菜单权限集合、按钮权限集合与被引用用户数 */
export interface RoleItem {
  id: number;
  name: string;
  remark: string | null;
  /** 菜单权限：可访问菜单 id 集合（升序） */
  menuIds: number[];
  /** 按钮权限（新授权点）：按钮配置 id 集合（升序） */
  buttonConfigIds: number[];
  /** 按钮权限（v1 兼容）：按钮定义 id 集合（由按钮配置推导，升序） */
  buttonIds: number[];
  /** 引用该角色的用户数（大于 0 时不可删除） */
  userCount: number;
}

/** 角色列表查询：统一分页/关键字 + 列排序参数 */
export type RoleListQuery = ListQuery & TableSortInput;

/** 角色候选项（用户分配角色下拉使用） */
export interface RoleOption {
  id: number;
  name: string;
}

/** 角色列表排序白名单（ADR-0026）：逻辑字段名 → sys_role 安全列；菜单/按钮/引用用户数为派生统计列不可排 */
const ROLE_SORT_FIELDS: Readonly<Record<string, string>> = {
  id: '`r`.`id`',
  name: '`r`.`name`',
  remark: '`r`.`remark`',
  createdAt: '`r`.`created_at`',
  updatedAt: '`r`.`updated_at`',
};

type RoleSortField = 'id' | 'name' | 'remark' | 'createdAt' | 'updatedAt';

function roleSortValue(role: SysRole, field: RoleSortField): string | number | null {
  switch (field) {
    case 'id':
      return Number(role.id);
    case 'name':
      return role.name.toLowerCase();
    case 'remark':
      return role.remark === null || role.remark === undefined ? null : role.remark.toLowerCase();
    case 'createdAt':
      return new Date(role.createdAt).getTime();
    case 'updatedAt':
      return new Date(role.updatedAt).getTime();
  }
}

function compareRoleSortValues(left: string | number | null, right: string | number | null): number {
  if (left === right) {
    return 0;
  }
  // 与 MySQL ORDER BY 一致：NULL 最小（升序在前、降序在后）
  if (left === null) {
    return -1;
  }
  if (right === null) {
    return 1;
  }
  return left < right ? -1 : 1;
}

function sortRolesByField(roles: SysRole[], field: RoleSortField, order: TableSortOrder): SysRole[] {
  const direction = order === 'asc' ? 1 : -1;
  return [...roles].sort((left, right) => {
    const compared = compareRoleSortValues(roleSortValue(left, field), roleSortValue(right, field));
    if (compared !== 0) {
      return compared * direction;
    }
    // 稳定次序兜底：同值按 id 同方向排序
    return (Number(left.id) - Number(right.id)) * direction;
  });
}

/** 角色授权树按钮节点：菜单下的按钮配置（授权点为配置 id，含有效权限码） */
export interface RoleGrantButtonNode {
  /** el-tree 节点唯一键（`button:<menuId>:<configId>`，同一表单/视图定义配置可在多菜单下出现） */
  key: string;
  nodeType: 'button';
  /** 与 configId 相同（按钮配置 id，授权保存值） */
  id: number;
  configId: number;
  menuId: number;
  buttonId: number;
  /** 按钮定义名称 */
  name: string;
  /** 生效本地名称（按钮配置本地覆盖 ?? 按钮定义名称） */
  label: string;
  /** 按钮类型：标准 / 自定义 */
  type: ButtonType;
  /** 有效权限码：标准按钮 `menu:<menuId>:<action>`；自定义按钮为定义 code */
  code: string;
  /** 按钮定义目录权限码 */
  buttonCode: string;
  icon: string;
  position: ButtonPosition;
  visible: boolean;
  /** 配置归属：menu（菜单自身）/ form（目标表单定义）/ view（目标视图定义） */
  ownerType: 'menu' | 'form' | 'view';
  ownerId: number;
  sort: number;
}

/** 角色授权树菜单节点：菜单为父节点，聚合该菜单按钮配置与目标表单/视图定义上的按钮配置 */
export interface RoleGrantMenuNode {
  key: string;
  nodeType: 'menu';
  id: number;
  name: string;
  code: string | null;
  icon: string;
  iconType: MenuIconType;
  contentType: MenuContentType;
  children: RoleGrantButtonNode[];
}

const NAME_MAX_LENGTH = 64;
const REMARK_MAX_LENGTH = 255;

function parseRoleName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, '请输入角色名称');
  }
  const name = value.trim();
  if (name.length > NAME_MAX_LENGTH) {
    throw new ApiError(400, `角色名称不能超过 ${NAME_MAX_LENGTH} 个字符`);
  }
  return name;
}

/** 备注：可选；空串/空白视为 null */
function parseRemark(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new ApiError(400, '备注格式不正确');
  }
  const remark = value.trim();
  if (!remark) {
    return null;
  }
  if (remark.length > REMARK_MAX_LENGTH) {
    throw new ApiError(400, `备注不能超过 ${REMARK_MAX_LENGTH} 个字符`);
  }
  return remark;
}

/** 权限 id 集合：必须为正整数数组；去重并升序 */
function parseIdSet(value: unknown, label: string): number[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new ApiError(400, `${label}格式不正确`);
  }
  const ids = new Set<number>();
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) {
      throw new ApiError(400, `${label}格式不正确`);
    }
    ids.add(item);
  }
  return [...ids].sort((a, b) => a - b);
}

@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class RoleService {
  @Inject()
  private readonly SysRole: typeof SysRole;

  @Inject()
  private readonly SysMenu: typeof SysMenu;

  @Inject()
  private readonly SysButton: typeof SysButton;

  @Inject()
  private readonly SysMenuButton: typeof SysMenuButton;

  @Inject()
  private readonly SysRoleMenu: typeof SysRoleMenu;

  @Inject()
  private readonly SysRoleButton: typeof SysRoleButton;

  @Inject()
  private readonly SysUserRole: typeof SysUserRole;

  /**
   * 角色管理列表（统一分页形状）：`keyword` 按角色名称/备注模糊搜索（忽略大小写与首尾空白）；
   * 列排序（ADR-0026）默认 createdAt 倒序（最新在前），白名单支持 id/name/remark/createdAt/updatedAt，
   * 非法字段/方向 400；未传分页参数按默认分页返回。
   */
  async listRoles(query: RoleListQuery): Promise<ListPage<RoleItem>> {
    const sort = parseTableSort(
      { sortField: query.sortField, sortOrder: query.sortOrder },
      { fields: ROLE_SORT_FIELDS, tiebreakers: ['`r`.`id`'] },
    );
    const sortField = sort.field as RoleSortField;
    const sortOrder = sort.order ?? 'desc';
    const keyword = query.keyword.toLowerCase();
    const activeRoles = (await this.SysRole.find().order('id', 'asc')).filter((role) => {
      if (role.isDeleted) {
        return false;
      }
      if (!keyword) {
        return true;
      }
      return role.name.toLowerCase().includes(keyword) || (role.remark ?? '').toLowerCase().includes(keyword);
    });
    const sortedRoles = sortRolesByField(activeRoles, sortField, sortOrder);
    const start = (query.page - 1) * query.pageSize;
    const pageRoles = sortedRoles.slice(start, start + query.pageSize);
    return {
      list: await this.toRoleItems(pageRoles),
      total: sortedRoles.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** 角色候选项（id + 名称，按 id 升序；供用户管理分配角色使用） */
  async listRoleOptions(): Promise<RoleOption[]> {
    const roles = (await this.SysRole.find().order('id', 'asc')).filter((role) => !role.isDeleted);
    return roles.map((role) => ({ id: Number(role.id), name: role.name }));
  }

  /**
   * 角色授权树（菜单 → 按钮配置）：菜单为父节点（按排序值/id 升序），
   * 子节点聚合该菜单自身按钮配置 + 目标表单/视图定义上配置的按钮（按排序值/id 升序；
   * 流程按钮 ownerType=flow 不参与角色按钮授权，不出现）。子节点含名称/本地名称/类型/有效权限码。
   */
  async getGrantOptionsTree(): Promise<RoleGrantMenuNode[]> {
    const menus = (await this.SysMenu.find().order('sort', 'asc').order('id', 'asc')).filter((menu) => !menu.isDeleted);
    const buttons = await this.SysButton.find();
    const configs = await this.SysMenuButton.find();
    const buttonById = new Map(buttons.map((button) => [Number(button.id), button]));
    return menus.map((menu) => {
      const menuId = Number(menu.id);
      const targetType = menu.contentType === 'form' || menu.contentType === 'view' ? menu.contentType : null;
      const targetId = menu.target === null || menu.target === undefined ? null : Number(menu.target);
      const candidates = configs
        .filter((config) => {
          if (config.ownerType === 'menu') {
            return Number(config.ownerId) === menuId;
          }
          if (targetType !== null && config.ownerType === targetType && targetId !== null) {
            return Number(config.ownerId) === targetId;
          }
          return false;
        })
        .sort((a, b) => Number(a.sort) - Number(b.sort) || Number(a.id) - Number(b.id));
      // 同一按钮定义多来源配置（视图/表单自身配置 + 历史菜单配置）时去重，优先目标定义配置；
      // 批量删除与删除共用权限码，角色树不单列（过滤 batchDelete 配置）
      const chosenByButton = new Map<number, (typeof candidates)[number]>();
      for (const config of candidates) {
        const button = buttonById.get(Number(config.buttonId));
        if (!button || standardButtonAction(button) === 'batchDelete') {
          continue;
        }
        const key = Number(button.id);
        const previous = chosenByButton.get(key);
        if (!previous || (previous.ownerType !== targetType && config.ownerType === targetType)) {
          chosenByButton.set(key, config);
        }
      }
      const chosenConfigs = [...chosenByButton.values()].sort(
        (a, b) => Number(a.sort) - Number(b.sort) || Number(a.id) - Number(b.id),
      );
      const children: RoleGrantButtonNode[] = [];
      for (const config of chosenConfigs) {
        const button = buttonById.get(Number(config.buttonId));
        if (!button) {
          continue;
        }
        const configId = Number(config.id);
        children.push({
          key: `button:${menuId}:${configId}`,
          nodeType: 'button',
          id: configId,
          configId,
          menuId,
          buttonId: Number(button.id),
          name: button.name,
          label: config.label ?? button.name,
          type: button.type === 'standard' ? 'standard' : 'custom',
          code: effectiveButtonCode(button, menuId),
          buttonCode: button.code,
          icon: config.icon ?? button.icon ?? '',
          position: config.position ?? button.position ?? 'toolbar',
          visible: config.visible === undefined || config.visible === null ? true : Boolean(config.visible),
          ownerType: config.ownerType as 'menu' | 'form' | 'view',
          ownerId: Number(config.ownerId),
          sort: Number(config.sort),
        });
      }
      return {
        key: `menu:${menuId}`,
        nodeType: 'menu',
        id: menuId,
        name: menu.name,
        code: menu.code ?? null,
        icon: menu.icon ?? '',
        iconType: menu.iconType ?? 'text',
        contentType: menu.contentType,
        children,
      };
    });
  }

  /** 角色详情 */
  async getRole(rawId: unknown): Promise<RoleItem> {
    const role = await this.findRoleOrThrow(rawId);
    const [item] = await this.toRoleItems([role]);
    return item;
  }

  /** 解析按钮授权入参：新字段 buttonConfigIds（按钮配置 id 集合）与 v1 兼容字段 buttonIds（按钮定义 id 集合，可同时提交并集） */
  private async resolveButtonGrants(payload: Record<string, unknown>): Promise<ButtonGrantDescriptor[]> {
    const configIds = 'buttonConfigIds' in payload ? parseIdSet(payload.buttonConfigIds, '按钮权限') : [];
    const buttonIds = 'buttonIds' in payload ? parseIdSet(payload.buttonIds, '按钮权限') : [];
    const configGrants = await resolveButtonConfigGrants(configIds);
    const legacyGrants = await resolveLegacyButtonGrants(buttonIds);
    const seen = new Set<string>();
    const grants: ButtonGrantDescriptor[] = [];
    for (const grant of [...configGrants, ...legacyGrants]) {
      const key = grant.configId !== null ? `config:${grant.configId}` : `button:${grant.buttonId}`;
      if (!seen.has(key)) {
        seen.add(key);
        grants.push(grant);
      }
    }
    return grants;
  }

  /** 新增角色：名称唯一；可同时保存菜单权限与按钮权限（buttonConfigIds 与 v1 兼容 buttonIds） */
  async createRole(input: unknown): Promise<RoleItem> {
    const payload = requireObject(input);
    const name = parseRoleName(payload.name);
    const remark = 'remark' in payload ? parseRemark(payload.remark) : null;
    const menuIds = parseIdSet(payload.menuIds, '菜单权限');

    await this.ensureNameAvailable(name);
    await this.validateMenuIds(menuIds);
    const buttonGrants = await this.resolveButtonGrants(payload);

    let role: SysRole;
    try {
      role = await this.SysRole.create({ name, remark, isDeleted: false });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ApiError(400, `角色名称「${name}」已存在`);
      }
      throw error;
    }
    const roleId = Number(role.id);
    await this.insertMenuLinks(roleId, menuIds);
    await this.insertButtonGrants(roleId, buttonGrants);
    return this.getRoleByIdOrThrow(roleId);
  }

  /**
   * 编辑角色：可修改名称/备注，并可整体替换菜单权限与按钮权限集合（未提交的授权字段保持不变；
   * 按钮权限可提交 buttonConfigIds 与/或 v1 兼容 buttonIds，任一出现即按并集整体替换）。
   */
  async updateRole(rawId: unknown, input: unknown): Promise<RoleItem> {
    const role = await this.findRoleOrThrow(rawId);
    const roleId = Number(role.id);
    const payload = requireObject(input);
    const changes: { name?: string; remark?: string | null } = {};

    if ('name' in payload) {
      const name = parseRoleName(payload.name);
      if (name !== role.name) {
        await this.ensureNameAvailable(name, roleId);
      }
      changes.name = name;
    }
    if ('remark' in payload) {
      changes.remark = parseRemark(payload.remark);
    }

    const hasMenuIds = 'menuIds' in payload;
    const hasButtonGrants = 'buttonConfigIds' in payload || 'buttonIds' in payload;
    const menuIds = hasMenuIds ? parseIdSet(payload.menuIds, '菜单权限') : [];
    if (hasMenuIds) {
      await this.validateMenuIds(menuIds);
    }
    const buttonGrants = hasButtonGrants ? await this.resolveButtonGrants(payload) : [];

    if (Object.keys(changes).length > 0) {
      try {
        await this.SysRole.update({ id: role.id }, changes);
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw new ApiError(400, `角色名称「${String(changes.name ?? '')}」已存在`);
        }
        throw error;
      }
    }
    if (hasMenuIds) {
      await this.SysRoleMenu.remove({ roleId }, true);
      await this.insertMenuLinks(roleId, menuIds);
    }
    if (hasButtonGrants) {
      await this.SysRoleButton.remove({ roleId }, true);
      await this.insertButtonGrants(roleId, buttonGrants);
    }
    return this.getRoleByIdOrThrow(roleId);
  }

  /**
   * 删除角色（软删进入回收站）：被（未删除的）用户引用时拒绝并明确提示（需先取消用户的该角色）；
   * 未被引用时仅写入删除人/删除时间并保留菜单/按钮授权关系（恢复原样，彻底删除时清理）。
   */
  async deleteRole(rawId: unknown, deletedBy: number): Promise<void> {
    const role = await this.findRoleOrThrow(rawId);
    const roleId = Number(role.id);
    if (await this.hasActiveUserLinks(roleId)) {
      throw new ApiError(400, `角色「${role.name}」已分配给用户，无法删除，请先取消用户的该角色`);
    }
    await this.softDeleteRole(roleId, deletedBy);
  }

  /**
   * 批量删除角色（整批原子软删进入回收站）：先校验全部 id 存在且均未被（未删除的）用户引用，
   * 任一不可删则整批失败并返回具体原因（不存在的 id → 404「角色不存在（ID：x）」；
   * 被引用 → 400「角色「名称」已分配给用户，无法删除，请先取消用户的该角色」），
   * 校验通过后统一写入删除人/删除时间并保留授权关系。
   */
  async batchDeleteRoles(input: unknown, deletedBy: number): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const roles: SysRole[] = [];
    for (const id of ids) {
      const role = await this.SysRole.findOne({ id });
      if (!role || role.isDeleted) {
        throw new ApiError(404, `角色不存在（ID：${id}）`);
      }
      roles.push(role);
    }
    for (const role of roles) {
      if (await this.hasActiveUserLinks(Number(role.id))) {
        throw new ApiError(400, `角色「${role.name}」已分配给用户，无法删除，请先取消用户的该角色`);
      }
    }
    for (const role of roles) {
      await this.softDeleteRole(Number(role.id), deletedBy);
    }
  }

  /** 角色是否仍被未删除的用户引用（软删用户视同不存在） */
  private async hasActiveUserLinks(roleId: number): Promise<boolean> {
    const rows = rawQueryRows(
      await rawQuery(
        this.SysUserRole,
        `SELECT ur.role_id FROM \`sys_user_role\` ur
         JOIN \`sys_user\` u ON u.id = ur.user_id AND u.is_deleted = 0
         WHERE ur.role_id = ? LIMIT 1`,
        [roleId],
      ),
    );
    return rows.length > 0;
  }

  private async softDeleteRole(roleId: number, deletedBy: number): Promise<void> {
    await rawQuery(
      this.SysRole,
      'UPDATE `sys_role` SET `is_deleted` = 1, `deleted_by` = ?, `deleted_at` = NOW(), `updated_at` = NOW() WHERE `id` = ? AND `is_deleted` = 0',
      [deletedBy, roleId],
    );
  }

  private async findRoleOrThrow(rawId: unknown): Promise<SysRole> {
    const id = typeof rawId === 'number' ? rawId : Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(404, '角色不存在');
    }
    const role = await this.SysRole.findOne({ id });
    if (!role || role.isDeleted) {
      throw new ApiError(404, '角色不存在');
    }
    return role;
  }

  private async getRoleByIdOrThrow(id: number): Promise<RoleItem> {
    const role = await this.SysRole.findOne({ id });
    if (!role || role.isDeleted) {
      throw new ApiError(404, '角色不存在');
    }
    const [item] = await this.toRoleItems([role]);
    return item;
  }

  private async toRoleItems(roles: SysRole[]): Promise<RoleItem[]> {
    if (roles.length === 0) {
      return [];
    }
    const roleIds = roles.map((role) => Number(role.id));
    const placeholders = roleIds.map(() => '?').join(', ');
    const roleMenuLinks = rawQueryRows(
      await rawQuery(
        this.SysRoleMenu,
        `SELECT role_id, menu_id FROM \`sys_role_menu\` WHERE role_id IN (${placeholders})`,
        roleIds,
      ),
    ).map((row) => ({ roleId: Number(row.role_id), menuId: Number(row.menu_id) }));
    const roleButtonLinks = rawQueryRows(
      await rawQuery(
        this.SysRoleButton,
        `SELECT role_id, button_id, config_id FROM \`sys_role_button\` WHERE role_id IN (${placeholders})`,
        roleIds,
      ),
    ).map((row) => ({
      roleId: Number(row.role_id),
      buttonId: Number(row.button_id),
      configId: row.config_id === null || row.config_id === undefined ? null : Number(row.config_id),
    }));
    const userCountRows = rawQueryRows(
      await rawQuery(
        this.SysUserRole,
        `SELECT ur.role_id AS role_id, COUNT(*) AS n FROM \`sys_user_role\` ur
         JOIN \`sys_user\` u ON u.id = ur.user_id AND u.is_deleted = 0
         WHERE ur.role_id IN (${placeholders}) GROUP BY ur.role_id`,
        roleIds,
      ),
    );

    const menuIdsByRole = new Map<number, number[]>();
    for (const link of roleMenuLinks) {
      const roleId = Number(link.roleId);
      const list = menuIdsByRole.get(roleId) ?? [];
      list.push(Number(link.menuId));
      menuIdsByRole.set(roleId, list);
    }
    const buttonIdsByRole = new Map<number, Set<number>>();
    const buttonConfigIdsByRole = new Map<number, Set<number>>();
    for (const link of roleButtonLinks) {
      const roleId = Number(link.roleId);
      const buttonSet = buttonIdsByRole.get(roleId) ?? new Set<number>();
      buttonSet.add(Number(link.buttonId));
      buttonIdsByRole.set(roleId, buttonSet);
      if (link.configId !== null && link.configId !== undefined) {
        const configSet = buttonConfigIdsByRole.get(roleId) ?? new Set<number>();
        configSet.add(Number(link.configId));
        buttonConfigIdsByRole.set(roleId, configSet);
      }
    }
    const userCountByRole = new Map<number, number>();
    for (const row of userCountRows) {
      userCountByRole.set(Number(row.role_id), Number(row.n));
    }

    return roles.map((role) => {
      const roleId = Number(role.id);
      return {
        id: roleId,
        name: role.name,
        remark: role.remark ?? null,
        menuIds: (menuIdsByRole.get(roleId) ?? []).sort((a, b) => a - b),
        buttonConfigIds: [...(buttonConfigIdsByRole.get(roleId) ?? [])].sort((a, b) => a - b),
        buttonIds: [...(buttonIdsByRole.get(roleId) ?? [])].sort((a, b) => a - b),
        userCount: userCountByRole.get(roleId) ?? 0,
      };
    });
  }

  private async ensureNameAvailable(name: string, excludeId?: number): Promise<void> {
    const existing = await this.SysRole.find({ name }).unscoped.first;
    if (existing && Number(existing.id) !== excludeId) {
      if (existing.isDeleted) {
        throw new ApiError(400, `角色名称「${name}」在回收站中，请先在回收站彻底删除后再使用`);
      }
      throw new ApiError(400, `角色名称「${name}」已存在`);
    }
  }

  private async validateMenuIds(menuIds: number[]): Promise<void> {
    if (menuIds.length === 0) {
      return;
    }
    const menus = (await this.SysMenu.find()).filter((menu) => !menu.isDeleted);
    const existing = new Set(menus.map((menu) => Number(menu.id)));
    if (menuIds.some((id) => !existing.has(id))) {
      throw new ApiError(400, '菜单权限中包含不存在的菜单');
    }
  }

  private async insertMenuLinks(roleId: number, menuIds: number[]): Promise<void> {
    for (const menuId of menuIds) {
      await this.SysRoleMenu.create({ roleId, menuId });
    }
  }

  private async insertButtonGrants(roleId: number, grants: ButtonGrantDescriptor[]): Promise<void> {
    for (const grant of grants) {
      await this.SysRoleButton.create({ roleId, buttonId: grant.buttonId, configId: grant.configId });
    }
  }
}
