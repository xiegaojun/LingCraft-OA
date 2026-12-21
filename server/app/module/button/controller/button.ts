import { HTTPController, HTTPMethod, HTTPMethodEnum, Inject } from 'egg';
import { success, type ApiEnvelope } from '../../../lib/api_response.ts';
import { ButtonService, type ButtonItem } from '../service/ButtonService.ts';

/**
 * 按钮定义只读目录（/api 前缀，统一响应 { code, message, data }）。
 * v3 起不再有「按钮管理」应用与全局按钮目录管理接口（新增/编辑/删除/候选项/旧目录列表均已移除）；
 * 仅保留按钮定义目录供表单/视图设计与运行时按 id/code 解析标准按钮定义与兼容旧数据（旧 v1 默认按钮、未清理的旧自定义按钮）：
 * - 内置应用专属定义（`app:<动作键>`）与内联自定义按钮内部定义行（`custom:view|form:...`）不出现在目录中；
 * - 仅需登录（表单/视图设计器读取标准按钮定义、运行时解析按钮配置用）。
 */
@HTTPController({ path: '/api/buttons' })
export class ButtonController {
  @Inject()
  private readonly buttonService: ButtonService;

  /** 按钮定义目录（只读，仅需登录）：标准按钮定义 + 兼容的旧按钮定义（排除内置应用专属定义与内联自定义内部定义行） */
  @HTTPMethod({ method: HTTPMethodEnum.GET, path: '/catalog' })
  async catalog(): Promise<ApiEnvelope<{ buttons: ButtonItem[] }>> {
    return success({ buttons: await this.buttonService.listButtonDefinitions() });
  }
}
