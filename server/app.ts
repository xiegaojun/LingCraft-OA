import { hashSync } from 'bcryptjs';
import type { Application, ILifecycleBoot } from 'egg';
import {
  BCRYPT_ROUNDS,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
  SysUser,
} from './app/module/auth/model/SysUser.ts';
import { BUILTIN_MENUS, SysMenu } from './app/module/menu/model/SysMenu.ts';

/**
 * 应用启动钩子：
 * 1. 自动创建缺失的元数据表（Leoric realm.sync，仅创建不存在的表，不改动已有表）；
 * 2. 空库（sys_user 无任何记录）时种子内置超级管理员 admin/123456（bcryptjs 哈希），重复启动不重复种子；
 * 3. 按内置 code 幂等补齐 11 个内置菜单：缺失才创建，已存在的不覆盖（保留管理员对名称/图标/排序的修改），
 *    重复启动不重复种子。
 */
export default class AppBootHook implements ILifecycleBoot {
  private readonly app: Application;

  constructor(app: Application) {
    this.app = app;
  }

  async willReady(): Promise<void> {
    // orm-plugin 已在 didLoad 阶段完成模型注册与连接
    const realm = this.app.leoricRegister.getOrCreateRealm(undefined);
    await realm.sync();

    const userCount = await SysUser.count();
    if (userCount === 0) {
      await SysUser.create({
        username: DEFAULT_ADMIN_USERNAME,
        name: '超级管理员',
        passwordHash: hashSync(DEFAULT_ADMIN_PASSWORD, BCRYPT_ROUNDS),
        status: 'enabled',
        isBuiltin: true,
      });
      this.app.logger.info('[bootstrap] seeded built-in super admin "%s"', DEFAULT_ADMIN_USERNAME);
    }

    await this.seedBuiltinMenus();
  }

  private async seedBuiltinMenus(): Promise<void> {
    const existing = await SysMenu.find();
    const existingCodes = new Set(existing.map((menu) => menu.code).filter((code): code is string => Boolean(code)));
    let seeded = 0;
    for (const builtin of BUILTIN_MENUS) {
      if (existingCodes.has(builtin.code)) {
        continue;
      }
      await SysMenu.create({
        name: builtin.name,
        icon: builtin.icon,
        sort: builtin.sort,
        contentType: 'builtin',
        target: null,
        code: builtin.code,
        isBuiltin: true,
      });
      seeded += 1;
    }
    if (seeded > 0) {
      this.app.logger.info('[bootstrap] seeded %d built-in menu(s)', seeded);
    }
  }
}
