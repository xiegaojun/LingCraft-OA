import path from 'node:path';
import { defineConfigFactory, type Context, type PartialEggConfig } from 'egg';
import { parseRuntimeEnv } from '../app/lib/runtime_env.ts';

/** 默认配置：所有可变的连接信息都可以通过环境变量覆盖 */
export default defineConfigFactory((appInfo) => {
  const runtimeEnv = parseRuntimeEnv(process.env.LC_RUNTIME_ENV);
  const releaseTestMode = process.env.RELEASE_TEST_MODE === 'true';
  const isTestRunner =
    process.env.EGG_SERVER_ENV === 'unittest' || process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  if (runtimeEnv === 'production' && releaseTestMode && !isTestRunner) {
    throw new Error('生产运行角色禁止开启 RELEASE_TEST_MODE');
  }
  const config = {
    // use for cookie sign key, should change to your own and keep security
    keys: appInfo.name + '_{{keys}}',

    // 全局中间件：统一错误响应在最外层，其次维护闸门（维护态不进入鉴权查库），最后 JWT 鉴权
    middleware: ['errorHandler', 'maintenance', 'auth'] as string[],

    // 前后端分离 + Authorization 头（ADR-0001）：不使用 Cookie / Session / CSRF
    security: {
      csrf: { enable: false },
    },

    // 后端监听地址（PORT 可覆盖；egg-bin dev --port 亦可覆盖）
    cluster: {
      listen: {
        hostname: '127.0.0.1',
        port: Number(process.env.PORT || 7001),
      },
    },

    multipart: {
      mode: 'file' as const,
      // 文件域允许任意扩展名的业务附件（类型/大小校验由文件与头像接口负责）
      whitelist: () => true,
      fileSize: '50mb',
      files: 20,
    },

    // 前端开发服务器直连后端时的跨域配置（凭证由 Authorization 头携带，不使用 Cookie）
    cors: {
      origin: (ctx: Context) => ctx.get('origin') || '*',
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-Menu-Id'],
      credentials: false,
    },

    // Leoric ORM（@eggjs/orm-plugin）：元数据表所在 MySQL 数据库
    orm: {
      client: process.env.MYSQL_CLIENT || 'mysql2',
      host: process.env.MYSQL_HOST || '127.0.0.1',
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER || 'root',
      password: process.env.MYSQL_PASSWORD || '123456',
      database: process.env.MYSQL_DATABASE || 'LingCraft-OA',
      // 连接排序规则与业务表/测试库一致（业务表受控 DDL 显式 COLLATE=utf8mb4_unicode_ci）：
      // 避免派生显示字段等表达式（COALESCE/TRIM 等）在与占位符比较时触发 MySQL 1267 Collation mix
      charset: 'utf8mb4_unicode_ci',
      connectionLimit: 10,
      // MySQL 8+/9 默认 caching_sha2_password：非 TLS 连接需允许客户端获取服务端公钥（配合 patches/leoric 透传该选项）
      allowPublicKeyRetrieval: true,
    },

    // JWT（ADR-0001）：Authorization: Bearer <token>，有效期 24h，无 refresh token
    jwt: {
      secret: process.env.JWT_SECRET || 'lingcraft-oa-dev-jwt-secret-please-change-in-prod',
      expiresInSeconds: 24 * 60 * 60,
      issuer: 'lingcraft-oa',
    },

    // auth 中间件配置：无需登录即可访问的 /api 路径
    auth: {
      publicPaths: ['/api/auth/login', '/api/auth/logout', '/api/health'],
    },

    // 文件域本地磁盘存储目录（ADR-0007）：默认 server/uploads，可用 FILE_STORAGE_DIR 覆盖
    fileStorage: {
      dir: process.env.FILE_STORAGE_DIR || path.join(appInfo.baseDir, 'uploads'),
    },

    // 发布管理与平台运行环境角色（LC_RUNTIME_ENV 非法值在 config 阶段直接抛错，防止角色配错误发布）
    release: {
      runtimeEnv,
      // 当前运行发布包根目录（含 release-meta.json / web/version.json；开发环境为仓库根，可用于读取根 package.json）
      packageRoot: process.env.RELEASE_PACKAGE_ROOT || path.resolve(appInfo.baseDir, '..'),
      releaseBaseDir: process.env.RELEASE_BASE_DIR || '/opt/lingcraft',
      remoteReleaseBaseDir: process.env.REMOTE_RELEASE_BASE_DIR || '/opt/lingcraft',
      remoteReleaseStateRoot: process.env.REMOTE_RELEASE_STATE_ROOT || '/var/lib/lingcraft',
      releaseStateRoot: process.env.RELEASE_STATE_ROOT || '/var/lib/lingcraft',
      releaseTestMode,
      minFreeBytes: Number(process.env.RELEASE_MIN_FREE_BYTES || 3 * 1024 * 1024 * 1024),
      deployOpsDir: process.env.DEPLOY_OPS_DIR || '/opt/lingcraft/ops',
      deploySecretKey: process.env.DEPLOY_SECRET_KEY || '',
    },
  } as PartialEggConfig;

  return config;
});
