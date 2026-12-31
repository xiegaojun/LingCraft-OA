<script setup lang="ts">
import { ref, watch } from 'vue';

/**
 * 审批备注输入弹窗（表单运行时只读详情页共用，票 #87 / #89）：
 * 审批出线（或详情聚合开关）启用「启用审批备注」时点击审批按钮/转交先弹出（0/500 计数，可留空「跳过」或填写后「确认」）；
 * 关闭弹窗（× / ESC）= 取消不执行，由父组件监听显隐变化清理待执行动作。
 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    /** 当前审批节点名称 */
    nodeName?: string | null;
    /** 触发弹窗的动作（审批按钮名称） */
    actionLabel?: string;
  }>(),
  {
    nodeName: '',
    actionLabel: '',
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'confirm', comment: string): void;
  (e: 'skip'): void;
}>();

const draft = ref('');

watch(
  () => props.modelValue,
  (open) => {
    if (open) draft.value = '';
  },
);

function onVisibleChange(value: boolean): void {
  emit('update:modelValue', value);
}

function confirm(): void {
  emit('confirm', draft.value);
}

function skip(): void {
  emit('skip');
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="填写审批备注"
    width="480px"
    append-to-body
    destroy-on-close
    :close-on-click-modal="false"
    @update:model-value="onVisibleChange"
  >
    <div class="comment-dialog-body" data-testid="flow-comment-dialog">
      <div class="comment-dialog-context">
        <span>节点：{{ nodeName || '—' }}</span>
        <el-tag v-if="actionLabel" size="small" type="success">{{ actionLabel }}</el-tag>
      </div>
      <div class="comment-dialog-label-row">
        <span>审批备注</span>
        <span>选填 · 最多 500 字</span>
      </div>
      <el-input
        v-model="draft"
        type="textarea"
        :rows="4"
        maxlength="500"
        show-word-limit
        placeholder="请输入审批备注（可跳过），说明同意依据、退回原因或需补充的材料…"
        data-testid="flow-comment-input"
      />
    </div>
    <template #footer>
      <div class="comment-dialog-footer">
        <span class="comment-dialog-note">跳过则不写入审批备注</span>
        <el-button data-testid="flow-comment-skip" @click="skip">跳过</el-button>
        <el-button type="primary" data-testid="flow-comment-confirm" @click="confirm">确认</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.comment-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.comment-dialog-context {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--lc-text-3);
}

.comment-dialog-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  font-size: 12px;
  color: var(--lc-text-muted);
}

.comment-dialog-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.comment-dialog-note {
  margin-right: auto;
  font-size: 12px;
  color: var(--lc-text-muted);
}
</style>
