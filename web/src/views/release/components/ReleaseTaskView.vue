<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { ReleaseTask } from '@/api/release';

const props = defineProps<{
  task: ReleaseTask | null;
  title: string;
  taskError: string;
  elapsedText: string;
}>();

const emit = defineEmits<{
  minimize: [];
  close: [];
}>();

const logBox = ref<HTMLElement | null>(null);

const status = computed(() => props.task?.status ?? 'pending');
const isTerminal = computed(() => status.value === 'success' || status.value === 'failed');
const progress = computed(() => Math.max(0, Math.min(100, Math.round(Number(props.task?.progress ?? 0) || 0))));

const statusText = computed(() => {
  if (status.value === 'success') return '已完成 100%';
  if (status.value === 'failed') return '执行失败';
  if (status.value === 'pending') return `排队中 ${progress.value}%`;
  return `进行中 ${progress.value}%`;
});

interface StepView {
  key: string;
  label: string;
  state: 'done' | 'doing' | 'failed' | 'pending';
}

const PIPELINES: Record<string, Array<[string, string]>> = {
  publish: [
    ['build', '本地构建前后端并预装纯生产依赖'],
    ['package', '生成不可变版本包（含 version.json 与 SHA-256）'],
    ['upload', '上传版本包到目标环境并校验完整性'],
    ['backup', '备份目标数据库（mysqldump）'],
    ['switch', '原子切换 current 软链接并重启服务'],
    ['restart', '重启本环境后端服务'],
    ['health', 'HTTP 健康检查与版本核验'],
    ['done', '更新部署台账并完成'],
  ],
  promote: [
    ['transfer', '跨机传输版本包并校验 SHA-256'],
    ['preflight', '目标机运行目录预检'],
    ['backup', '备份目标数据库（mysqldump）'],
    ['switch', '原子切换 current 软链接并重启服务'],
    ['health', 'HTTP 健康检查与版本核验'],
    ['done', '更新部署台账并完成'],
  ],
  switch: [
    ['init', '校验目标版本包目录与元数据'],
    ['backup', '备份当前数据库（保留最近 20 份）'],
    ['preflight', '运行目录与权限预检'],
    ['switch', '原子切换 current 软链接与静态入口'],
    ['restart', '重启本环境后端服务'],
    ['health', '健康检查与版本核验'],
    ['done', '更新部署台账并完成'],
  ],
  'db-restore': [
    ['init', '校验备份文件与确认域名'],
    ['snapshot', '生成恢复前安全快照'],
    ['restore', '导入数据库备份快照'],
    ['health', '健康检查与恢复核验'],
    ['done', '记录台账并完成'],
  ],
};

const steps = computed<StepView[]>(() => {
  const t = props.task;
  if (!t) return [];
  const rawSteps = t['steps'];
  if (Array.isArray(rawSteps) && rawSteps.length > 0) {
    return rawSteps.map((item, i) => {
      const obj = (item ?? {}) as Record<string, unknown>;
      const label = String(obj.label || obj.title || obj.name || `步骤 ${i + 1}`);
      const st = String(obj.status || obj.state || 'pending');
      return {
        key: String(obj.key || i),
        label,
        state:
          st === 'done' || st === 'success'
            ? 'done'
            : st === 'doing' || st === 'running'
              ? 'doing'
              : st === 'failed'
                ? 'failed'
                : 'pending',
      };
    });
  }
  const defs = (PIPELINES[String(t.action || '')] ?? PIPELINES.switch).map(([key, label]) => ({ key, label }));
  const currentKey = String(t.step || 'init');
  let idx = defs.findIndex((d) => d.key === currentKey);
  if (idx === -1) {
    if (t.status !== 'success') {
      defs.push({ key: currentKey, label: `当前阶段：${currentKey}` });
      idx = defs.length - 1;
    } else {
      idx = defs.length - 1;
    }
  }
  return defs.map((d, i) => {
    let state: StepView['state'] = 'pending';
    if (t.status === 'success') state = 'done';
    else if (i < idx) state = 'done';
    else if (i === idx) state = t.status === 'failed' ? 'failed' : 'doing';
    return { ...d, state };
  });
});

const logLines = computed<string[]>(() => {
  const t = props.task;
  if (!t) return [];
  if (Array.isArray(t.logs)) return t.logs.map((l) => String(l));
  if (typeof t['logText'] === 'string' && t['logText']) return String(t['logText']).split(/\r?\n/);
  return [];
});

watch(
  logLines,
  async () => {
    await nextTick();
    if (logBox.value) logBox.value.scrollTop = logBox.value.scrollHeight;
  },
  { flush: 'post' },
);
</script>

<template>
  <div
    class="rm-overlay"
    data-testid="release-task-overlay"
    @click.self="isTerminal ? emit('close') : emit('minimize')"
  >
    <div class="rm-modal w620" data-testid="release-task-dialog">
      <div class="rm-modal-head">
        <h3>
          {{ title }}
          <span
            class="rm-badge"
            :class="status === 'success' ? 'green' : status === 'failed' ? 'red' : 'amber'"
            data-testid="task-status-badge"
          >
            {{ statusText }}
          </span>
        </h3>
        <button
          type="button"
          class="rm-modal-close"
          aria-label="收起或关闭任务弹窗"
          @click="isTerminal ? emit('close') : emit('minimize')"
        >
          ✕
        </button>
      </div>
      <div class="rm-modal-body">
        <div v-if="taskError && !task" class="rm-banner danger" data-testid="task-load-error">
          {{ taskError }}
        </div>
        <template v-if="task">
          <div v-if="task.status === 'success'" class="rm-banner success" data-testid="task-success-banner">
            <span class="rm-banner-icon">✓</span>
            <span><b>任务已完成</b> · 版本状态与部署台账已刷新，可点击下方按钮关闭。</span>
          </div>
          <div v-else-if="task.status === 'failed'" class="rm-banner danger" data-testid="task-failed-banner">
            <span class="rm-banner-icon">!</span>
            <span>
              <b>任务执行失败</b>：{{ task.error || '请查看下方日志尾部' }}。
              如切换后健康检查未通过，脚本会自动切回上一版本；具体结果请结合日志与部署台账确认。
            </span>
          </div>
          <div v-if="taskError" class="rm-banner warn">
            任务状态暂时读取失败（目标机重启或网络波动中自动重试）：{{ taskError }}
          </div>

          <div class="rm-row rm-spread">
            <span class="rm-text-2">
              任务编号 <b class="mono">{{ task.taskId }}</b>
            </span>
            <span class="mono rm-muted" style="font-size: 12px">已用时 {{ elapsedText }}</span>
          </div>
          <div class="rm-subline" style="margin-top: 4px">
            目标版本
            <b class="mono">{{
              task.targetReleaseId || task.releaseId || task.job?.targetReleaseId || task.job?.releaseId || '—'
            }}</b>
            · 当前阶段 <span class="mono">{{ task.step || 'init' }}</span>
          </div>
          <div class="rm-progress" :class="status === 'success' ? 'success' : status === 'failed' ? 'failed' : ''">
            <i :style="{ width: `${status === 'success' ? 100 : progress}%` }"></i>
          </div>

          <div class="rm-steps" data-testid="task-steps">
            <div
              v-for="(s, i) in steps"
              :key="s.key"
              class="rm-step"
              :class="s.state"
              :style="s.state === 'failed' ? 'border-color: var(--lc-danger)' : ''"
            >
              <div
                class="s-ico"
                :style="s.state === 'failed' ? 'background: var(--lc-danger-bg); color: var(--lc-danger)' : ''"
              >
                {{ s.state === 'done' ? '✓' : s.state === 'failed' ? '×' : i + 1 }}
              </div>
              <div style="flex: 1">{{ s.label }}</div>
              <span class="rm-subline mono">
                {{
                  s.state === 'done' ? '完成' : s.state === 'doing' ? '进行中…' : s.state === 'failed' ? '失败' : '等待'
                }}
              </span>
            </div>
          </div>

          <div class="rm-field-label">实时执行日志</div>
          <div ref="logBox" class="rm-console-log" data-testid="task-log-box">
            <div v-if="logLines.length === 0" class="rm-muted">等待任务日志输出…</div>
            <div v-for="(line, idx) in logLines" :key="idx">{{ line }}</div>
          </div>
        </template>
      </div>
      <div class="rm-modal-foot">
        <span class="rm-muted" style="font-size: 11.5px">可安全收起弹窗，任务由后端与独立系统任务继续执行</span>
        <div class="rm-row">
          <button
            v-if="!isTerminal"
            type="button"
            class="rm-btn"
            data-testid="task-minimize-btn"
            @click="emit('minimize')"
          >
            后台继续（收起）
          </button>
          <button v-else type="button" class="rm-btn primary" data-testid="task-close-btn" @click="emit('close')">
            关闭并刷新列表
          </button>
          <button
            v-if="!isTerminal"
            type="button"
            class="rm-btn plain-primary"
            data-testid="task-close-running-btn"
            title="关闭进度窗口但保留后台轮询"
            @click="emit('minimize')"
          >
            收起窗口
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
