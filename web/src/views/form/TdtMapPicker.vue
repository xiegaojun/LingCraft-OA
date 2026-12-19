<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { loadTianditu, resolveTiandituKey, type TdtMapLike, type TdtPoint } from './tianditu';

/**
 * 天地图选点（FcTdtMapPicker）：需配置天地图 Key（环境变量 VITE_TIANDITU_KEY 或本地设置 lingcraft_tdt_key）。
 * 未配置 Key 时显示禁用占位提示，不阻塞其它组件；配置后点击地图选点，值为 { lng, lat }。
 */
const props = defineProps<{
  modelValue?: TdtPoint | null;
  disabled?: boolean;
  testid?: string;
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: TdtPoint | null): void;
}>();

const apiKey = resolveTiandituKey();
const containerRef = ref<HTMLElement | null>(null);
const loadError = ref('');
let mapInstance: TdtMapLike | null = null;

const hasPoint = computed(
  () =>
    Boolean(props.modelValue) &&
    typeof props.modelValue?.lng === 'number' &&
    typeof props.modelValue?.lat === 'number',
);

const coordText = computed(() =>
  hasPoint.value
    ? `${Number(props.modelValue?.lng).toFixed(4)}, ${Number(props.modelValue?.lat).toFixed(4)}`
    : '',
);

function syncMarker(center: boolean): void {
  const T = window.T;
  if (!mapInstance || !T) return;
  try {
    mapInstance.clearOverlays?.();
    if (hasPoint.value && props.modelValue) {
      const lnglat = new T.LngLat(props.modelValue.lng, props.modelValue.lat);
      mapInstance.addOverlay?.(new T.Marker(lnglat));
      if (center) {
        mapInstance.centerAndZoom?.(lnglat, 12);
      }
    }
  } catch {
    // 地图实例状态异常时不影响表单其它字段
  }
}

function pickPoint(lng: number, lat: number): void {
  if (props.disabled) return;
  emit('update:modelValue', {
    lng: Math.round(lng * 1_000_000) / 1_000_000,
    lat: Math.round(lat * 1_000_000) / 1_000_000,
  });
}

function clearPoint(): void {
  if (props.disabled) return;
  emit('update:modelValue', null);
}

onMounted(async () => {
  if (!apiKey) return;
  try {
    await loadTianditu(apiKey);
    await nextTick();
    const T = window.T;
    if (!containerRef.value || !T) return;
    const map = new T.Map(containerRef.value);
    mapInstance = map;
    const handler = (event: { lnglat: { getLng(): number; getLat(): number } }): void => {
      pickPoint(event.lnglat.getLng(), event.lnglat.getLat());
    };
    if (typeof map.addEventListener === 'function') {
      map.addEventListener('click', handler);
    } else if (typeof map.on === 'function') {
      map.on('click', handler);
    }
    const initial = props.modelValue;
    map.centerAndZoom?.(
      new T.LngLat(initial?.lng ?? 116.397, initial?.lat ?? 39.909),
      initial ? 12 : 5,
    );
    syncMarker(false);
  } catch {
    loadError.value = '天地图加载失败，请检查 Key 与网络';
  }
});

watch(
  () => props.modelValue,
  () => syncMarker(true),
  { deep: true },
);

onBeforeUnmount(() => {
  try {
    mapInstance?.destroy?.();
  } catch {
    // 忽略销毁异常
  }
  mapInstance = null;
});
</script>

<template>
  <div class="tdt-map-picker" :data-testid="testid">
    <template v-if="!apiKey">
      <div class="tdt-map-disabled" data-testid="tdt-map-disabled" aria-disabled="true">
        未配置天地图 Key，地图选点不可用（请设置环境变量 VITE_TIANDITU_KEY 或本地设置 lingcraft_tdt_key）
      </div>
      <div v-if="hasPoint" class="tdt-map-coords" data-testid="tdt-map-coords">{{ coordText }}</div>
    </template>
    <template v-else>
      <div ref="containerRef" class="tdt-map-container" data-testid="tdt-map-container" />
      <div class="tdt-map-bar">
        <span class="tdt-map-coords" data-testid="tdt-map-coords">
          {{ hasPoint ? coordText : '点击地图选择位置' }}
        </span>
        <el-button
          v-if="hasPoint && !disabled"
          size="small"
          link
          type="danger"
          data-testid="tdt-map-clear"
          @click="clearPoint"
        >
          清除选点
        </el-button>
      </div>
      <div v-if="loadError" class="tdt-map-error" data-testid="tdt-map-error">{{ loadError }}</div>
    </template>
  </div>
</template>

<style scoped>
.tdt-map-picker {
  width: 100%;
}

.tdt-map-disabled {
  padding: 12px 14px;
  border: 1px dashed var(--lc-border);
  border-radius: var(--lc-radius);
  color: var(--lc-text-muted);
  font-size: 12px;
  background: var(--lc-surface-2, transparent);
  cursor: not-allowed;
  user-select: none;
}

.tdt-map-container {
  width: 100%;
  height: 320px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  overflow: hidden;
}

.tdt-map-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.tdt-map-coords {
  margin-top: 4px;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.tdt-map-error {
  margin-top: 4px;
  font-size: 12px;
  color: var(--lc-danger);
}
</style>
