import {
  HTTPBody,
  HTTPContext,
  HTTPController,
  HTTPMethod,
  HTTPMethodEnum,
  HTTPParam,
  HTTPQuery,
  Inject,
  type Context,
} from 'egg';
import { readFile } from 'node:fs/promises';
import { ApiError, success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { parseFormIdFilter, parseListQuery, type ListPage } from '../../../lib/list_query.ts';
import { requireEntryMenuIdHeader } from '../../../lib/request_meta.ts';
import { isSuperAdmin } from '../../auth/model/SysUser.ts';
import { PermissionService } from '../../perm/service/PermissionService.ts';
import {
  ViewService,
  type ViewDataPage,
  type ViewFormOption,
  type ViewImportResult,
  type ViewItem,
  type ViewRuntimeButton,
  type ViewStandardButtonOption,
} from '../service/ViewService.ts';

/**
 * 视图接口（/api 前缀，统一响应 { code, message, data }）：
 * - 视图定义 CRUD 与设计器候选项需「视图设计」菜单权限（view-design），写接口另需固定按钮权限
 *   （add / edit / delete）；
 * - 视图定义详情额外允许拥有指向该视图的视图类菜单权限的用户读取（视图运行时按定义渲染）。
 */
@HTTPController({ path: '/api/views' })
export class ViewController {
  @Inject()
  private readonly viewService: ViewService;

  @Inject()
  private readonly permissionService: PermissionService;

  /**
   * 视图设计列表（统一分页形状 `{ list, total, page, pageSize }`，默认 createdAt 倒序）：
   * `?page=&pageSize=&keyword=&formId=&sortField=&sortOrder=`，keyword 按名称搜索，formId 按绑定目标表单（数据源）筛选；
   * 排序字段白名单校验，非法字段/方向 400；未传分页参数按默认分页返回。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'keyword' }) keyword: string | undefined,
    @HTTPQuery({ name: 'formId' }) formId: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ListPage<ViewItem>>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'view-design');
    return success(
      await this.viewService.listViews(parseListQuery({ page, pageSize, keyword }), parseFormIdFilter(formId), {
        sortField,
        sortOrder,
      }),
    );
  }

  /** 视图设计器候选项：未删除表单及其字段元数据（配置列/搜索项用） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/options' })
  async options(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ forms: ViewFormOption[] }>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'view-design');
    return success({ forms: await this.viewService.listFormOptions() });
  }

  /** 视图设计器固定标准按钮选项（v3 固定 8 个，默认标记前 4 个） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/button-options' })
  async buttonOptions(@HTTPContext() ctx: Context): Promise<ApiEnvelope<{ buttons: ViewStandardButtonOption[] }>> {
    await this.permissionService.assertMenuCode(ctx.currentUser!, 'view-design');
    return success({ buttons: await this.viewService.listStandardViewButtons() });
  }

  /** 视图定义详情（视图设计或拥有指向该视图的视图菜单权限） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<ViewItem>> {
    await this.permissionService.assertCanViewView(ctx.currentUser!, id);
    return success(await this.viewService.getView(id));
  }

  /**
   * 视图数据查询（分页 + 结构化筛选，多条件 AND；body 数据源分别来自主表单 / 组合表单 / 自定义 API 代理）：
   * `?page=&pageSize=&filters=<JSON 数组 [{ field, operator, value }]>&sortField=&sortOrder=`；
   * 排序默认 createdAt 倒序，single/join 走白名单校验（非法字段/方向 400），api 原样透传给自定义 API；
   * 视图设计或拥有指向该视图的视图菜单权限可读（视图运行时列表页）。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/data' })
  async data(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPQuery({ name: 'page' }) page: string | undefined,
    @HTTPQuery({ name: 'pageSize' }) pageSize: string | undefined,
    @HTTPQuery({ name: 'filters' }) filters: string | undefined,
    @HTTPQuery({ name: 'sortField' }) sortField: string | undefined,
    @HTTPQuery({ name: 'sortOrder' }) sortOrder: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ViewDataPage>> {
    await this.permissionService.assertCanViewView(ctx.currentUser!, id);
    return success(
      await this.viewService.queryViewData(id, { page, pageSize, filters, sortField, sortOrder }, ctx.currentUser),
    );
  }

  /**
   * 视图导出 xlsx（附件响应）：`?filters=<JSON 数组>` 按当前筛选导出全部匹配行，
   * 列为视图可见列、表头为列标题（按列格式化配置输出文本）。
   * 普通用户必须携带 X-Menu-Id 入口菜单（视图类且指向该视图）并拥有 menu:<menuId>:export 按钮权限；admin 绕过。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/export' })
  async exportData(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPQuery({ name: 'filters' }) filters: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<void> {
    const header = requireEntryMenuIdHeader(ctx.get('X-Menu-Id'), isSuperAdmin(ctx.currentUser!), '导出数据', '导出');
    if (header !== null) {
      await this.permissionService.assertViewActionPermission(ctx.currentUser!, header, id, 'export');
    }
    const result = await this.viewService.exportViewXlsx(id, { filters }, ctx.currentUser);
    ctx.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    ctx.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(result.filename)}`);
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.body = result.buffer;
  }

  /**
   * 视图导入 xlsx（multipart 字段 file）：仅数据源为单表单的视图可用；
   * 按表头匹配字段并全量校验，存在错误行则整体不写入并返回 `{ total, imported: 0, errors: [{ row, message }] }`；
   * 全部通过才整批新增记录。普通用户必须携带 X-Menu-Id 视图入口菜单并拥有 menu:<menuId>:import 按钮权限。
   */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/import' })
  async importData(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ViewImportResult>> {
    const header = requireEntryMenuIdHeader(ctx.get('X-Menu-Id'), isSuperAdmin(ctx.currentUser!), '导入数据', '导入');
    try {
      if (header !== null) {
        await this.permissionService.assertViewActionPermission(ctx.currentUser!, header, id, 'import');
      }
      const file = (ctx.request.files ?? [])[0];
      if (!file) {
        throw new ApiError(400, '请上传要导入的 .xlsx 文件');
      }
      const buffer = await readFile(file.filepath);
      const result = await this.viewService.importViewRecords(
        id,
        { filename: file.filename ?? '', buffer },
        Number(ctx.currentUser!.id),
      );
      return success(result);
    } finally {
      await ctx.cleanupRequestFiles();
    }
  }

  /**
   * 视图运行时按钮：视图按钮配置（未配置时为默认 新增/编辑/删除/查看）+ 兼容的视图级配置行 +
   * 当前视图菜单（menuId）的按钮配置（去重、自定义按钮兼容旧配置）；仅返回当前用户拥有生效权限码的按钮
   * （标准按钮 menu:<menuId>:<动作键>、自定义按钮定义 code；内置超管拥有全部按钮）。
   * 视图设计或拥有指向该视图的视图菜单权限可读（视图运行时列表页）。
   */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/buttons' })
  async runtimeButtons(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPQuery({ name: 'menuId' }) menuId: string | undefined,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<{ buttons: ViewRuntimeButton[] }>> {
    await this.permissionService.assertCanViewView(ctx.currentUser!, id);
    const buttons = await this.viewService.listRuntimeButtons(id, menuId);
    if (isSuperAdmin(ctx.currentUser!)) {
      return success({ buttons });
    }
    const permissions = await this.permissionService.getUserPermissions(ctx.currentUser!);
    const allowed = new Set(permissions.buttonCodes);
    return success({ buttons: buttons.filter((button) => allowed.has(button.code)) });
  }

  /** 新建视图（需视图设计新增按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<ViewItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'view-design', 'add');
    return success(await this.viewService.createView(body));
  }

  /** 编辑视图（需视图设计编辑按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<ViewItem>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'view-design', 'edit');
    return success(await this.viewService.updateView(id, body));
  }

  /** 批量删除视图（整批原子；需视图设计删除按钮权限；软删） */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/batch-delete' })
  async batchRemove(@HTTPBody() body: unknown, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'view-design', 'delete');
    await this.viewService.batchDeleteViews(body, Number(ctx.currentUser!.id));
    return success(null);
  }

  /** 删除视图（软删；需视图设计删除按钮权限） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string, @HTTPContext() ctx: Context): Promise<ApiEnvelope<null>> {
    await this.permissionService.assertBuiltinAppButtonPermission(ctx.currentUser!, 'view-design', 'delete');
    await this.viewService.deleteView(id, Number(ctx.currentUser!.id));
    return success(null);
  }
}
