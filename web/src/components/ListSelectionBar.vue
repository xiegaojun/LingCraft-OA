<script setup lang="ts">
/** 管理列表左下角勾选状态：「已选 N 项」+「清除勾选」 */
defineProps<{
  count: number;
  testid: string;
}>();

const emit = defineEmits<{
  (e: 'clear'): void;
}>();
</script>

<template>
  <div class="list-selection-bar">
    <span class="list-selected-count" :data-testid="`${testid}-selected-count`">已选 {{ count }} 项</span>
    <el-button
      link
      type="primary"
      size="small"
      :disabled="count === 0"
      :data-testid="`${testid}-clear-selection-btn`"
      @click="emit('clear')"
    >
      清除勾选
    </el-button>
  </div>
</template>
