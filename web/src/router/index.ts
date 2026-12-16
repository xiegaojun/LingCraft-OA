import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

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
  }

  return true;
});

export default router;
