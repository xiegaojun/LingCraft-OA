import { createApp } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus from 'element-plus';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import 'element-plus/dist/index.css';
import 'element-plus/theme-chalk/dark/css-vars.css';
import 'vxe-pc-ui/lib/style.css';
import 'vxe-table/lib/style.css';
import VxeUI from 'vxe-pc-ui';
import VxeUITable from 'vxe-table';
import './styles/main.css';
import './styles/desktop.css';
import './styles/console.css';
import App from './App.vue';
import router from './router';
import { setUnauthorizedHandler } from './api/http';
import { useAuthStore } from './stores/auth';
import { applyThemeClass, readCachedSettings } from './stores/settings';

// 启动时按本地缓存的用户主题立即应用 html 主题类（默认深色），避免首屏闪烁
applyThemeClass(readCachedSettings().theme);

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);
app.use(router);
app.use(ElementPlus, { locale: zhCn });
// vxe-table + vxe-pc-ui（fcVxeDataTable 数据表格运行时）
app.use(VxeUI);
app.use(VxeUITable);

// 任一接口返回 401（令牌缺失/过期/无效）时：清除本地令牌并回到登录页
setUnauthorizedHandler(() => {
  const auth = useAuthStore(pinia);
  auth.clearAuth();
  if (router.currentRoute.value.name !== 'login') {
    void router.replace({ name: 'login' });
  }
});

app.mount('#app');
