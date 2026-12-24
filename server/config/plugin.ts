import tracerPlugin from '@eggjs/tracer';
import corsPlugin from '@eggjs/cors';

export default {
  // 链路追踪插件
  ...tracerPlugin(),
  // 跨域支持（前端开发服务器直连后端时使用；默认开发方式经 Vite 代理为同源）
  ...corsPlugin(),
};
