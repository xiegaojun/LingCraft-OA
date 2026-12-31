import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { useSettingsStore } from '@/stores/settings';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      redirect: { name: 'desktop' },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/LoginView.vue'),
      meta: { public: true },
    },
    {
      path: '/desktop',
      name: 'desktop',
      component: () => import('@/views/DesktopView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: { name: 'desktop' },
    },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();

  if (to.meta.public) {
    if (to.name === 'login' && auth.token) {
      return { name: 'desktop' };
    }
    return true;
  }

  if (!auth.token) {
    return { name: 'login', query: { redirect: to.fullPath } };
  }

  if (!auth.user) {
    try {
      await auth.loadCurrentUser();
    } catch {
      auth.clearAuth();
      return { name: 'login', query: { redirect: to.fullPath } };
    }
    // 启动（已有令牌）时拉取当前用户服务端偏好并写入本地缓存；失败不阻塞进入桌面（桌面会重试）
    await useSettingsStore()
      .loadSettings()
      .catch(() => undefined);
  }

  return true;
});

export default router;
