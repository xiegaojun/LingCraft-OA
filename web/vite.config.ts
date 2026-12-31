import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';

// API proxy target: the Egg backend. Overridable so E2E can point at a test-DB server.
const apiTarget = process.env.API_PROXY_TARGET || 'http://127.0.0.1:7001';
const devPort = Number(process.env.WEB_PORT || 5173);
const previewPort = Number(process.env.WEB_PREVIEW_PORT || 4173);
const releaseId = process.env.VITE_APP_RELEASE_ID || 'dev';

/** 把与 __APP_RELEASE_ID__ 同源的 releaseId 写进 dist/version.json，杜绝包元数据与前端内嵌版本错配 */
function emitVersionJson(): Plugin {
  return {
    name: 'lingcraft-emit-version-json',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: `${JSON.stringify({ releaseId, buildTime: new Date().toISOString() }, null, 2)}\n`,
      });
    },
  };
}

export default defineConfig({
  define: {
    __APP_RELEASE_ID__: JSON.stringify(releaseId),
  },
  plugins: [vue(), emitVersionJson()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: devPort,
    // 开发端口被占用时自动递增（实际地址见 Vite 启动输出）；E2E 的 preview 仍保持 strictPort
    strictPort: false,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
      // 文件免登录直链（非 /api 前缀）
      '/files': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: previewPort,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
      },
      // 文件免登录直链（非 /api 前缀）
      '/files': {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
});
