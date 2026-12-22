import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// API proxy target: the Egg backend. Overridable so E2E can point at a test-DB server.
const apiTarget = process.env.API_PROXY_TARGET || 'http://127.0.0.1:7001';
const devPort = Number(process.env.WEB_PORT || 5173);
const previewPort = Number(process.env.WEB_PREVIEW_PORT || 4173);

export default defineConfig({
  define: {
    __APP_RELEASE_ID__: JSON.stringify(process.env.VITE_APP_RELEASE_ID || 'dev'),
  },
  plugins: [vue()],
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
