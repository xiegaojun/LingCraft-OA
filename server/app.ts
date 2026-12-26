import type { Application, ILifecycleBoot } from 'egg';
import { AppBootstrap } from './app/lib/app_bootstrap.ts';

/**
 * 应用启动钩子入口。
 *
 * 具体实现位于 ./lib/app_bootstrap.ts，供 Egg 启动流程（willReady）与票 #101 同步导入后的
 * 进程内 schema 对齐（runAppBootstrap）共用，避免维护两套迁移/种子逻辑。
 */
export default class AppBootHook implements ILifecycleBoot {
  private readonly boot: AppBootstrap;

  constructor(app: Application) {
    this.boot = new AppBootstrap(app);
  }

  async willReady(): Promise<void> {
    await this.boot.willReady();
  }
}
