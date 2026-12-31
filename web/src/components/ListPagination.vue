<script setup lang="ts">
import { LIST_PAGE_SIZES } from '@/composables/usePagedList';

/** 管理列表分页组件：页码 + 每页条数（10/20/50/100） */
defineProps<{
  page: number;
  pageSize: number;
  total: number;
  testid: string;
}>();

const emit = defineEmits<{
  (e: 'page-change', page: number): void;
  (e: 'size-change', size: number): void;
}>();

const pageSizes = [...LIST_PAGE_SIZES];
</script>

<template>
  <div class="list-pagination">
    <el-pagination
      :current-page="page"
      :page-size="pageSize"
      :page-sizes="pageSizes"
      :total="total"
      layout="total, sizes, prev, pager, next"
      size="small"
      background
      :data-testid="`${testid}-pagination`"
      @current-change="(value: number) => emit('page-change', value)"
      @size-change="(value: number) => emit('size-change', value)"
    />
  </div>
</template>
