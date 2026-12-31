import { computed, ref, watch } from 'vue';
import { useDesktopStore } from '@/stores/desktop';
import { matchesMenuKeyword } from '@/utils/menu';
import type { MenuItem } from '@/types/api';

/** 任务栏菜单搜索：输入即按名称/编码过滤，键盘上下选择、回车打开、Esc 清空/收起 */
export function useMenuSearch() {
  const desktop = useDesktopStore();
  const query = ref('');
  const panelOpen = ref(false);
  const activeIndex = ref(0);

  const results = computed<MenuItem[]>(() => {
    if (!query.value.trim()) {
      return desktop.sortedMenus;
    }
    return desktop.sortedMenus.filter((menu) => matchesMenuKeyword(menu, query.value));
  });

  // 菜单列表刷新导致结果变化时，把活动项夹回有效范围
  watch(results, (list) => {
    if (activeIndex.value >= list.length) {
      activeIndex.value = Math.max(0, list.length - 1);
    }
  });

  function openPanel(): void {
    panelOpen.value = true;
    activeIndex.value = 0;
  }

  function closePanel(): void {
    panelOpen.value = false;
  }

  function onInput(): void {
    panelOpen.value = true;
    activeIndex.value = 0;
  }

  function setActive(index: number): void {
    activeIndex.value = index;
  }

  function move(delta: number): void {
    const n = results.value.length;
    if (!n) return;
    activeIndex.value = (activeIndex.value + delta + n) % n;
  }

  function openMenu(menu: MenuItem): void {
    desktop.openMenu(menu.id);
    query.value = '';
    panelOpen.value = false;
  }

  function openActive(): void {
    const menu = results.value[activeIndex.value];
    if (menu) openMenu(menu);
  }

  function onKeydown(event: KeyboardEvent): void {
    // 中文输入法选词回车/Esc 不触发搜索操作
    if (event.isComposing || event.keyCode === 229) return;
    if (!panelOpen.value) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        openPanel();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        openPanel();
        activeIndex.value = Math.max(0, results.value.length - 1);
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      openActive();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      if (query.value) query.value = '';
      else panelOpen.value = false;
    }
  }

  return {
    query,
    panelOpen,
    activeIndex,
    results,
    openPanel,
    closePanel,
    onInput,
    setActive,
    openMenu,
    onKeydown,
  };
}
