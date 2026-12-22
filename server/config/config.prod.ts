import { defineConfig } from 'egg';

// 发布管理相关配置（release.runtimeEnv / releaseBaseDir / releaseStateRoot / releaseTestMode / deployOpsDir / deploySecretKey）
// 统一由 config.default.ts 读取环境变量：LC_RUNTIME_ENV、RELEASE_BASE_DIR、RELEASE_STATE_ROOT、RELEASE_TEST_MODE、
// DEPLOY_OPS_DIR、DEPLOY_SECRET_KEY（生产由 /etc/lingcraft/<env>.env 注入，RELEASE_TEST_MODE 必须为 false）。
export default defineConfig({
  // 生产环境
});
