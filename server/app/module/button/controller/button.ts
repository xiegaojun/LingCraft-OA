import { HTTPBody, HTTPController, HTTPMethod, HTTPMethodEnum, HTTPParam, HTTPQuery, Inject } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { ButtonService, type ButtonItem } from '../service/ButtonService.ts';

/**
 * 按钮管理接口（/api 前缀，统一响应 { code, message, data }）。
 * 需登录（auth 中间件校验 Bearer 令牌）。
 */
@HTTPController({ path: '/api/buttons' })
export class ButtonController {
  @Inject()
  private readonly buttonService: ButtonService;

  /** 按钮列表；`?menuId=` 按所属菜单筛选 */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '' })
  async list(@HTTPQuery({ name: 'menuId' }) menuId?: string): Promise<ApiEnvelope<ButtonItem[]>> {
    return success(await this.buttonService.listButtons(menuId));
  }

  /** 新增按钮 */
  @HTTPMethod({ method: HTTPMethodEnum.POST, path: '' })
  async create(@HTTPBody() body: unknown): Promise<ApiEnvelope<ButtonItem>> {
    return success(await this.buttonService.createButton(body));
  }

  /** 编辑按钮 */
  @HTTPMethod({ method: HTTPMethodEnum.PUT, path: '/:id' })
  async update(@HTTPParam({ name: 'id' }) id: string, @HTTPBody() body: unknown): Promise<ApiEnvelope<ButtonItem>> {
    return success(await this.buttonService.updateButton(id, body));
  }

  /** 删除按钮 */
  @HTTPMethod({ method: HTTPMethodEnum.DELETE, path: '/:id' })
  async remove(@HTTPParam({ name: 'id' }) id: string): Promise<ApiEnvelope<null>> {
    await this.buttonService.deleteButton(id);
    return success(null);
  }
}
