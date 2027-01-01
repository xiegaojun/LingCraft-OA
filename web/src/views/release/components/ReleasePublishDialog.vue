<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  fetchReleaseAggregateVersions,
  promoteRelease,
  publishRelease,
  type ReleaseAggregate,
  type ReleaseEnvKey,
  type ReleaseEnvSummary,
} from '@/api/release';
import { ENV_LABELS, formatBytes, metaString, shortGitSha } from '../utils';

const props = defineProps<{
  initialMode: 'new' | 'existing';
  defaultTarget: ReleaseEnvKey;
  defaultVersion: string;
  envs: ReleaseEnvSummary[];
  canPublish: boolean;
}>();

const emit = defineEmits<{
  close: [];
  started: [payload: { taskId: string; envKey: ReleaseEnvKey; title: string }];
}>();

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const VERSION_MAX_LENGTH = 50;

const mode = ref<'new' | 'existing'>(props.initialMode);
const targetEnv = ref<ReleaseEnvKey>(props.defaultTarget);
const version = ref(props.defaultVersion);
const versionTouched = ref(false);
const remark = ref('');
const submitting = ref(false);
const errorMsg = ref('');

// 打开弹窗后再加载到 defaultVersion 时自动填入（用户已手动修改则不覆盖）
watch(
  () => props.defaultVersion,
  (v) => {
    if (!versionTouched.value) version.value = v;
  },
);

const versionValidation = computed(() => {
  const v = version.value.trim();
  if (!v) return { ok: false, message: '版本号不能为空（必填）' };
  if (v.length > VERSION_MAX_LENGTH) return { ok: false, message: '版本号不能超过 50 个字符' };
  if (!VERSION_PATTERN.test(v)) return { ok: false, message: '格式不正确：需为 x.y.z，可带 -beta.1 后缀' };
  return { ok: true, message: '格式正确' };
});

const aggregate = ref<ReleaseAggregate | null>(null);
const aggLoading = ref(false);
const selectedReleaseId = ref('');

const sourceEnv = computed<ReleaseEnvKey>(() => (targetEnv.value === 'prod' ? 'test' : 'prod'));
const sourceSummary = computed(() => props.envs.find((e) => e.envKey === sourceEnv.value));

const candidates = computed(() => {
  if (!aggregate.value) return [];
  return aggregate.value.versions.filter((v) => {
    const inSource = targetEnv.value === 'prod' ? v.inTest : v.inProd;
    const inTarget = targetEnv.value === 'prod' ? v.inProd : v.inTest;
    return inSource && !inTarget;
  });
});

async function loadAggregate(): Promise<void> {
  if (!props.canPublish || aggLoading.value) return;
  aggLoading.value = true;
  try {
    aggregate.value = await fetchReleaseAggregateVersions();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '读取跨机聚合版本失败';
  } finally {
    aggLoading.value = false;
  }
}

watch(
  mode,
  (m) => {
    errorMsg.value = '';
    if (m === 'existing' && !aggregate.value) void loadAggregate();
  },
  { immediate: true },
);

watch(
  [candidates, targetEnv],
  () => {
    if (!candidates.value.some((c) => c.id === selectedReleaseId.value)) {
      selectedReleaseId.value = candidates.value[0]?.id ?? '';
    }
  },
  { immediate: true },
);

onMounted(() => {
  if (mode.value === 'existing' && !aggregate.value) void loadAggregate();
});

const mainButtonText = computed(() => {
  if (submitting.value) return mode.value === 'existing' ? '正在发起转推…' : '正在发起构建发布…';
  return mode.value === 'existing' ? '开始转推并部署' : '开始构建并发布';
});

async function onSubmit(): Promise<void> {
  if (submitting.value || !props.canPublish) return;
  if (mode.value === 'new' && !versionValidation.value.ok) return;
  errorMsg.value = '';
  submitting.value = true;
  try {
    if (mode.value === 'existing') {
      if (!selectedReleaseId.value) {
        errorMsg.value = '请先选择要转推的版本包';
        return;
      }
      const { taskId } = await promoteRelease({
        sourceEnv: sourceEnv.value,
        targetEnv: targetEnv.value,
        releaseId: selectedReleaseId.value,
        confirmNoDbRollback: true,
      });
      emit('started', {
        taskId,
        envKey: targetEnv.value,
        title: `正在转推版本包到${ENV_LABELS[targetEnv.value]}`,
      });
    } else {
      const { taskId } = await publishRelease({
        envKey: targetEnv.value,
        version: version.value.trim(),
        remark: remark.value.trim(),
      });
      emit('started', {
        taskId,
        envKey: targetEnv.value,
        title: `正在发布新版本到${ENV_LABELS[targetEnv.value]}`,
      });
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '发布请求失败，请稍后重试';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="rm-overlay" data-testid="release-publish-overlay" @click.self="emit('close')">
    <div class="rm-modal" data-testid="release-publish-dialog">
      <div class="rm-modal-head">
        <h3>{{ mode === 'existing' ? '部署已有版本包（跨机转推）' : '构建并发布新版本' }}</h3>
        <button type="button" class="rm-modal-close" aria-label="关闭发布弹窗" @click="emit('close')">✕</button>
      </div>
      <div class="rm-modal-body">
        <div class="rm-banner danger" v-if="errorMsg" data-testid="release-publish-error">
          <span class="rm-banner-icon">!</span>
          <span>{{ errorMsg }}</span>
        </div>

        <div class="rm-row" style="margin-bottom: 12px">
          <div class="rm-seg">
            <button
              type="button"
              :class="{ active: mode === 'new' }"
              data-testid="publish-mode-new"
              @click="mode = 'new'"
            >
              本地打新包发布
            </button>
            <button
              type="button"
              :class="{ active: mode === 'existing' }"
              data-testid="publish-mode-existing"
              @click="mode = 'existing'"
            >
              部署已有版本包
            </button>
          </div>
        </div>

        <template v-if="mode === 'new'">
          <div class="rm-field">
            <label class="rm-field-label">目标环境（仅开发环境可发起构建与发布）</label>
            <div class="rm-radio-cards">
              <div
                class="rm-radio-card"
                :class="{ active: targetEnv === 'test' }"
                data-testid="publish-target-test"
                @click="targetEnv = 'test'"
              >
                <div class="rc-title">
                  <span>测试环境</span>
                  <span v-if="targetEnv === 'test'" class="rm-badge amber">已选</span>
                </div>
                <div class="rc-sub mono">
                  {{ props.envs.find((e) => e.envKey === 'test')?.domain || '—' }} · 端口
                  {{ props.envs.find((e) => e.envKey === 'test')?.backendPort || '—' }}
                </div>
              </div>
              <div
                class="rm-radio-card"
                :class="{ active: targetEnv === 'prod' }"
                data-testid="publish-target-prod"
                @click="targetEnv = 'prod'"
              >
                <div class="rc-title">
                  <span>生产环境</span>
                  <span class="rm-badge red">谨慎</span>
                </div>
                <div class="rc-sub mono">
                  {{ props.envs.find((e) => e.envKey === 'prod')?.domain || '—' }} · 端口
                  {{ props.envs.find((e) => e.envKey === 'prod')?.backendPort || '—' }}
                </div>
              </div>
            </div>
          </div>
          <div class="rm-field" data-testid="publish-version-field">
            <div class="ver-field-head">
              <label class="rm-field-label" for="publish-version-input"
                >版本号 <span class="ver-required">*</span></label
              >
              <span class="ver-label-hint">默认 <code>package.json</code></span>
            </div>
            <input
              id="publish-version-input"
              v-model="version"
              type="text"
              class="rm-input ver-input"
              style="width: 100%"
              data-testid="publish-version-input"
              maxlength="50"
              autocomplete="off"
              spellcheck="false"
              placeholder="例如 0.2.0 或 0.2.0-beta.1"
              @input="versionTouched = true"
            />
            <div class="ver-help-row">
              <span class="ver-help-main">默认取自项目根目录 package.json 的 version，本次发布可修改</span>
              <span
                class="ver-help-side"
                :class="versionValidation.ok ? 'ver-status-ok' : 'ver-status-err'"
                data-testid="publish-version-feedback"
                >{{ versionValidation.ok ? '✓ 格式正确' : `✕ ${versionValidation.message}` }}</span
              >
            </div>
            <div class="ver-relation-note">
              格式：x.y.z，可带 -beta.1 后缀（最长 50 字符） · 版本号允许重复，releaseId 仍是唯一不可变标识
            </div>
          </div>
          <div class="rm-field">
            <label class="rm-field-label">版本备注（写入不可变版本包元数据，可选）</label>
            <input
              v-model="remark"
              type="text"
              class="rm-input"
              style="width: 100%"
              data-testid="publish-remark-input"
              maxlength="200"
              placeholder="填写本次版本说明（可选）"
            />
          </div>
        </template>

        <template v-else>
          <div class="rm-banner">
            从{{ ENV_LABELS[sourceEnv] }}已有版本包转推到{{ ENV_LABELS[targetEnv] }}（SHA-256
            一致、不重新编译）。版本号随包流转、无需填写，releaseId
            保持不变。下方列出源环境留存且目标环境尚未部署的版本包。
          </div>
          <div class="rm-field">
            <div class="rm-spread" style="margin-bottom: 8px">
              <label class="rm-field-label" style="margin-bottom: 0"
                >选择目标环境与源版本包（当前目标：{{ ENV_LABELS[targetEnv] }}）</label
              >
            </div>
            <div class="rm-radio-cards" style="margin-bottom: 10px">
              <div
                class="rm-radio-card"
                :class="{ active: targetEnv === 'test' }"
                data-testid="promote-target-test"
                @click="targetEnv = 'test'"
              >
                <div class="rc-title">
                  <span>转推到：测试环境</span><span v-if="targetEnv === 'test'" class="rm-badge amber">已选</span>
                </div>
                <div class="rc-sub">源：生产环境</div>
              </div>
              <div
                class="rm-radio-card"
                :class="{ active: targetEnv === 'prod' }"
                data-testid="promote-target-prod"
                @click="targetEnv = 'prod'"
              >
                <div class="rc-title">
                  <span>转推到：生产环境</span>
                  <span class="rm-badge red">谨慎</span>
                </div>
                <div class="rc-sub">源：测试环境</div>
              </div>
            </div>
            <div class="rm-subline" style="margin-bottom: 8px">
              源：{{ ENV_LABELS[sourceEnv] }}（{{ sourceSummary?.domain || '—' }}）
            </div>
            <div v-if="aggLoading" class="rm-subline" style="padding: 8px 0">正在读取两端聚合版本列表…</div>
            <div
              v-else-if="candidates.length === 0"
              class="rm-card rm-muted"
              data-testid="promote-empty-tip"
              style="text-align: center; padding: 16px"
            >
              另一环境暂无可转推的新版本包（目标环境已同步拥有源环境全部可用版本包）
            </div>
            <div v-else style="max-height: 190px; overflow-y: auto">
              <label
                v-for="c in candidates"
                :key="c.id"
                class="rm-radio-card"
                :class="{ active: selectedReleaseId === c.id }"
                style="display: block; margin-bottom: 8px"
                :data-testid="`promote-candidate-${c.id}`"
              >
                <div class="rc-title">
                  <span class="rm-row">
                    <input
                      v-model="selectedReleaseId"
                      type="radio"
                      name="promote-candidate"
                      class="rm-checkbox"
                      :value="c.id"
                    />
                    <span class="mono">{{ c.id }}</span>
                  </span>
                  <span class="rm-badge" :class="selectedReleaseId === c.id ? 'amber' : ''">{{
                    selectedReleaseId === c.id ? '已选' : '可选'
                  }}</span>
                </div>
                <div class="rc-sub">
                  {{ metaString(c.meta, 'remark') || '无备注' }} · Git {{ shortGitSha(metaString(c.meta, 'gitSha')) }}
                  <template v-if="typeof c.meta?.sizeBytes === 'number'">
                    · 约 {{ formatBytes(c.meta.sizeBytes as number) }}</template
                  >
                </div>
              </label>
            </div>
          </div>
        </template>

        <div class="rm-field-label" style="margin-top: 8px">发布前自动预检与执行保障（执行时逐项落实）</div>
        <div class="rm-check-list">
          <div>本地构建与 tegg 模块 package.json 校验</div>
          <div>纯生产依赖已随包预装（Linux 纯 JS 可直接运行）</div>
          <div>目标机 SHA-256 完整性校验</div>
          <div>发布前自动 mysqldump 备份目标数据库</div>
          <div>原子切换 current 软链接 + 健康检查</div>
          <div>启动失败自动切回上一版本并恢复服务</div>
        </div>
        <div class="rm-banner warn" style="margin-top: 12px; margin-bottom: 0">
          发布只更新程序代码，<b>绝不覆盖</b>目标环境的表单、视图、流程定义与业务数据。同一环境同一时间仅允许一个部署任务。
        </div>
      </div>
      <div class="rm-modal-foot">
        <span class="rm-muted" style="font-size: 11.5px">任务异步落库执行 · 浏览器关闭不会中断推送</span>
        <div class="rm-row">
          <button type="button" class="rm-btn" @click="emit('close')">取消</button>
          <button
            type="button"
            class="rm-btn primary"
            data-testid="release-publish-submit"
            :disabled="
              submitting ||
              (mode === 'existing' && (!selectedReleaseId || aggLoading)) ||
              (mode === 'new' && !versionValidation.ok)
            "
            @click="onSubmit"
          >
            {{ mainButtonText }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
