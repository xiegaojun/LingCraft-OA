import type { SysUser } from '../app/module/auth/model/SysUser.ts';

declare module 'egg' {
  interface EggAppConfig {
    /** JWT 鉴权配置（ADR-0001） */
    jwt: {
      secret: string;
      expiresInSeconds: number;
      issuer: string;
    };
    /** auth 中间件配置 */
    auth: {
      publicPaths: string[];
    };
    /** 文件域本地磁盘存储配置（ADR-0007） */
    fileStorage: {
      dir: string;
    };
    /** 发布管理配置（票 #71，LC_RUNTIME_ENV 与 RELEASE_* 环境变量） */
    release: {
      runtimeEnv: 'development' | 'test' | 'production';
      /** 当前运行发布包根目录（含 release-meta.json / web/version.json；开发环境为仓库根） */
      packageRoot: string;
      releaseBaseDir: string;
      remoteReleaseBaseDir?: string;
      remoteReleaseStateRoot?: string;
      releaseStateRoot: string;
      releaseTestMode: boolean;
      minFreeBytes: number;
      deployOpsDir: string;
      deploySecretKey: string;
    };
  }

  interface Context {
    /** 通过 JWT 鉴权后由 auth 中间件注入的当前用户 */
    currentUser?: SysUser;
  }
}
