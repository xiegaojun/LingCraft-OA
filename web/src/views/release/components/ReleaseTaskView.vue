<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { ReleaseEnvKey, ReleaseTask } from '@/api/release';
import { ENV_LABELS } from '../utils';

const props = defineProps<{
  task: ReleaseTask | null;
  title: string;
  taskError: string;
  elapsedText: string;
  sourceEnv?: ReleaseEnvKey;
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

// step 编码与后端 ReleaseActionService.ts、release-apply.sh、db-restore.sh 实际写入值一一对应
const PIPELINES: Record<string, Array<[string, string]>> = {
  publish: [
    ['build', '本地构建前后端并预装纯生产依赖'],
    ['package', '生成自包含版本包（含元数据与 SHA-256）'],
    ['upload', '上传版本包到目标环境并校验完整性'],
    ['init', '初始化目标部署与磁盘空间校验'],
    ['backup', '备份目标数据库（mysqldump）'],
    ['preflight', '预生成清单、去重与运行目录权限预检'],
    ['switch', '切换版本软链接与静态入口'],
    ['restart', '重启后端服务'],
    ['health', '健康检查'],
    ['done', '完成'],
  ],
  promote: [
    ['transfer', '跨机传输版本包并校验 SHA-256'],
    ['init', '初始化目标部署与磁盘空间校验'],
    ['backup', '备份目标数据库（mysqldump）'],
    ['preflight', '预生成清单、去重与运行目录权限预检'],
    ['switch', '切换版本软链接与静态入口'],
    ['restart', '重启后端服务'],
    ['health', '健康检查'],
    ['done', '完成'],
  ],
  switch: [
    ['init', '初始化目标部署与磁盘空间校验'],
    ['backup', '备份当前数据库（保留最近 20 份）'],
    ['preflight', '预生成清单、去重与运行目录权限预检'],
    ['switch', '切换版本软链接与静态入口'],
    ['restart', '重启后端服务'],
    ['health', '健康检查'],
    ['done', '完成'],
  ],
  'db-restore': [
    ['precheck', '校验备份文件与连接参数预检'],
    ['maintenance', '进入维护窗口并停止业务服务'],
    ['backup', '生成恢复前安全快照'],
    ['restore', '导入数据库备份快照'],
    ['restart', '重新启动业务服务'],
    ['health', '健康检查与恢复核验'],
    ['done', '完成'],
  ],
  bootstrap: [
    ['check', '服务器环境初始化检查'],
    ['upload', '上传初始化脚本与部署配置包'],
    ['apply', '执行服务器环境初始化脚本（Node/MySQL/Nginx/目录权限）'],
    ['done', '完成'],
  ],
  sync: [
    ['precheck', '同步前预检与源端对象探测'],
    ['files', '拉取并校验上传文件归档'],
    ['db', '只读导出并校验源库快照'],
    ['verify', '产物与清单回读校验'],
    ['maintenance', '进入维护态并停止业务访问'],
    ['import', '本机覆盖导入（保留部署三表）'],
    ['align', '进程内 schema 对齐'],
    ['done', '完成'],
  ],
};

const isSyncTask = computed(() => props.task?.action === 'sync');

const steps = computed<StepView[]>(() => {
  const t = props.task;
  if (!t) return [];
  const defs = (PIPELINES[String(t.action || '')] ?? PIPELINES.switch).map(([key, label]) => ({ key, label }));
  const currentKey = String(t.step || 'init');
  let idx = defs.findIndex((d) => d.key === currentKey);
  if (idx === -1) {
    // 未知 step（如自动回退 rollback）绝不追加到末尾；按 progress 百分比估算所在阶段索引
    if (currentKey === 'rollback') {
      idx = Math.max(
        0,
        defs.findIndex((d) => d.key === 'health'),
      );
    } else {
      idx = Math.min(defs.length - 1, Math.floor((progress.value / 100) * defs.length));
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

const isRemoteTimeout = computed(() => {
  const jobErr = props.task?.job && typeof props.task.job['error'] === 'string' ? String(props.task.job['error']) : '';
  const err = `${props.task?.error || ''}\n${jobErr}`;
  return (
    err.includes('REMOTE_TIMEOUT_ERROR') ||
    err.includes('等待远端终态超时') ||
    (err.includes('远端') && err.includes('超时'))
  );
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
          <div v-if="isSyncTask && !isTerminal" class="rm-banner warn" data-testid="sync-maintenance-hint">
            <span class="rm-banner-icon">!</span>
            <span>
              同步进入覆盖导入时会短暂进入维护态：页面将展示维护遮罩、暂停任务轮询并改轮询 <b>/api/health</b>；
              维护结束后自动清除登录态，整库已替换，请用源环境账号重新登录。
            </span>
          </div>
          <div v-if="task.status === 'success'" class="rm-banner success" data-testid="task-success-banner">
            <span class="rm-banner-icon">✓</span>
            <span v-if="isSyncTask">
              <b>环境数据同步已完成</b> · 整库已替换，请用源环境账号重新登录；覆盖前安全快照已生成。
            </span>
            <span v-else><b>任务已完成</b> · 版本状态与部署台账已刷新，可点击下方按钮关闭。</span>
          </div>
          <div v-else-if="isRemoteTimeout" class="rm-banner warn" data-testid="task-remote-timeout-banner">
            <span class="rm-banner-icon">!</span>
            <span>
              <b>远端任务状态获取超时，目标机任务可能仍在执行。请先登录服务器核实，勿立即重试。</b>
              <div class="rm-subline" style="margin-top: 4px">{{ task.error || '等待远端终态超时' }}</div>
            </span>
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
            <b v-if="!isSyncTask" class="mono">{{
              task.targetReleaseId || task.releaseId || task.job?.targetReleaseId || task.job?.releaseId || '—'
            }}</b>
            <b v-else>不涉及版本变更（程序版本保持不变）</b>
            · 当前阶段 <span class="mono">{{ task.step || 'init' }}</span>
            <template v-if="isSyncTask && sourceEnv">
              · 源环境 <b>{{ ENV_LABELS[sourceEnv] }}</b></template
            >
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
                {{ s.state === 'done' ? '✓' : s.state === 'failed' ? '✕' : i + 1 }}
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
            v-if="isRemoteTimeout"
            type="button"
            class="rm-btn"
            data-testid="task-timeout-close-btn"
            @click="emit('close')"
          >
            关闭
          </button>
          <button
            v-if="!isTerminal && !isRemoteTimeout"
            type="button"
            class="rm-btn"
            data-testid="task-minimize-btn"
            @click="emit('minimize')"
          >
            后台继续（收起）
          </button>
          <button v-else type="button" class="rm-btn primary" data-testid="task-close-btn" @click="emit('close')">
            {{ isRemoteTimeout ? '关闭' : '关闭并刷新列表' }}
          </button>
          <button
            v-if="!isTerminal && !isRemoteTimeout"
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
