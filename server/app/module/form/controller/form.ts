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
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { FormRecordService, type FormRecordItem, type FormRecordPage } from '../service/FormRecordService.ts';
import { FormService, type FormItem } from '../service/FormService.ts';

/**
 * 表单设计接口（/api 前缀，统一响应 { code, message, data }）：
 * 表单定义 CRUD（保存即建表）与业务记录 CRUD（分页/详情/新增/更新/软删）。
 * 需登录（auth 中间件校验 Bearer 令牌）；菜单级权限校验在 #6 接入。
 */
@HTTPController({ path: '/api/forms' })
export class FormController {
  @Inject()
  private readonly formService: FormService;

  @Inject()
  private readonly formRecordService: FormRecordService;

  /** 表单定义列表；`?keyword=` 按名称/表名搜索 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(@HTTPQuery({ name: 'keyword' }) keyword?: string): Promise<ApiEnvelope<FormItem[]>> {
    return success(await this.formService.listForms(keyword));
  }

  /** 表单定义详情 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id' })
  async detail(@HTTPParam({ name: 'id' }) id: string): Promise<ApiEnvelope<FormItem>> {
    return success(await this.formService.getForm(id));
  }

  /** 新增表单：校验并规范化字段元数据 → 落库 → 创建业务表 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown): Promise<ApiEnvelope<FormItem>> {
    return success(await this.formService.createForm(body));
  }

  /** 编辑表单（名称/布局/字段属性） */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(@HTTPParam({ name: 'id' }) id: string, @HTTPBody() body: unknown): Promise<ApiEnvelope<FormItem>> {
    return success(await this.formService.updateForm(id, body));
  }

  /** 删除表单（仅软删元数据，不删除物理业务表） */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string): Promise<ApiEnvelope<null>> {
    await this.formService.deleteForm(id);
    return success(null);
  }

  /** 业务记录分页列表（排除软删）；`?page=&pageSize=` */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/records' })
  async listRecords(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPQuery({ name: 'page' }) page?: string,
    @HTTPQuery({ name: 'pageSize' }) pageSize?: string,
  ): Promise<ApiEnvelope<FormRecordPage>> {
    return success(await this.formRecordService.listRecords(id, { page, pageSize }));
  }

  /** 业务记录详情 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/:id/records/:recordId' })
  async recordDetail(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    return success(await this.formRecordService.getRecord(id, recordId));
  }

  /** 新增业务记录 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '/:id/records' })
  async createRecord(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    const userId = Number(ctx.currentUser!.id);
    return success(await this.formRecordService.createRecord(id, body, userId));
  }

  /** 更新业务记录 */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id/records/:recordId' })
  async updateRecord(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPBody() body: unknown,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<FormRecordItem>> {
    const userId = Number(ctx.currentUser!.id);
    return success(await this.formRecordService.updateRecord(id, recordId, body, userId));
  }

  /** 软删业务记录 */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id/records/:recordId' })
  async deleteRecord(
    @HTTPParam({ name: 'id' }) id: string,
    @HTTPParam({ name: 'recordId' }) recordId: string,
    @HTTPContext() ctx: Context,
  ): Promise<ApiEnvelope<null>> {
    const userId = Number(ctx.currentUser!.id);
    await this.formRecordService.deleteRecord(id, recordId, userId);
    return success(null);
  }
}
