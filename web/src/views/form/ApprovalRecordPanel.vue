<script setup lang="ts">
import { computed, h, ref, watch } from 'vue';
import { fetchRecordFlowDetail } from '@/api/flows';
import { ApiError } from '@/api/http';
import { avatarColor, avatarInitial } from '@/utils/avatar';
import type { FlowDetail, FlowNodePreview, FlowProgressItem, FlowRoundItem } from '@/types/api';
import { flowActionLabel, flowMultiModeLabel, flowStatusLabel, flowTaskStatusLabel } from '@/views/flow/flow-format';

/**
 * 审批记录业务组件（只读）：按当前记录（flow_instance_id / 最新实例）以纵向步骤条展示审批全过程；
 * 已完成节点取审批历史（含发起人提交）、当前节点取待办任务、未来节点取流程定义预解析名单；无实例时显示空态。
 * 外观事实来源：docs/design/v5-samples/approval-record.html（哑光、无 backdrop-filter）。
 */
const props = defineProps<{
  formId: number | null;
  recordId: number | null;
  /** 当前记录的流程实例 id（提交审批后变化时刷新） */
  flowInstanceId?: number | null;
  /** 只读详情流程动作成功后的原地刷新序号（实例 id 不变时触发重载） */
  refreshSeq?: number;
  title?: string;
}>();

/** 步骤条图标：描边取 currentColor（哑光无填充），路径与 v5 样例一致 */
const ICON_PATHS = {
  check: 'M5 12.5l4.2 4.2L19 7',
  back: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  clock: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7v5l3 2',
  branch:
    'M6 3a2 2 0 1 0 0 4a2 2 0 1 0 0-4M18 4a2 2 0 1 0 0 4a2 2 0 1 0 0-4M6 17a2 2 0 1 0 0 4a2 2 0 1 0 0-4M6 7v10M18 8c0 5-12 3-12 9',
  flag: 'M5 21V4M5 4h13l-2.5 4.5L18 13H5',
  userPlus: 'M10 4.8a3.2 3.2 0 1 0 0 6.4a3.2 3.2 0 1 0 0-6.4M4 20c.6-3.8 2.6-5.5 6-5.5s5.4 1.7 6 5.5M19 8v6M16 11h6',
} as const;

type IconName = keyof typeof ICON_PATHS;

const ArIcon = (iconProps: { name: IconName; size?: number }) =>
  h(
    'svg',
    {
      class: 'ar-icon',
      width: iconProps.size ?? 13,
      height: iconProps.size ?? 13,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    },
    [h('path', { d: ICON_PATHS[iconProps.name] })],
  );

type TagTone = 'success' | 'danger' | 'warning' | 'brand' | 'violet' | 'info';

interface StepTag {
  text: string;
  tone: TagTone;
}

interface StepPerson {
  key: string;
  name: string;
  /** 底层任务状态：pending / approved / rejected / transferred / cancelled */
  status: string;
  done: boolean;
  statusText: string;
  tone: TagTone;
  time: string;
}

/** 步骤条上的一步：已完成（提交）、当前节点、未来节点 */
interface RecordStep {
  key: string;
  kind: 'submit' | 'current' | 'future';
  status: 'done' | 'current' | 'future';
  nodeId: string;
  nodeName: string;
  tags: StepTag[];
  sub: string;
  time: string;
  actorName: string;
  actionTag: StepTag | null;
  comment: string;
  rejectTarget: string;
  /** 当前节点本轮任务（含已同意 / 待处理 / 未处理 / 已转交） */
  people: StepPerson[];
  /** 当前节点本轮剩余待处理人（「共 N 人」与副文案只统计本轮待处理人） */
  pendingPeople: StepPerson[];
  /** 当前活动轮已产生的动作记录（会签进行中 / 转交 / 撤回转交 / 退回转交人等即时展示） */
  records: RoundRecordView[];
  stackPending: string;
  /** 会签完成进度（仅会签节点，只按本轮计算） */
  multiProgress: { done: number; total: number } | null;
  /** 未来节点审批人来源 */
  sourceLabel: string;
  sourceNames: string;
  approvers: Array<{ userId: number; name: string }>;
  unresolved: string;
  /** 结束节点说明 */
  endHint: string;
  /** 多分支标注（「按审批结果流转」） */
  branchHint: string;
}

/** 轮次卡内的一条动作记录（审批历史） */
interface RoundRecordView {
  key: string;
  actorName: string;
  actionText: string;
  actionTone: TagTone;
  comment: string;
  targetText: string;
  isTransfer: boolean;
  time: string;
}

/** 已结束轮次卡：同一审批节点同一次到达的全部人员任务状态、动作记录与回退目标 */
interface RoundStep {
  key: string;
  kind: 'round';
  status: 'done';
  nodeId: string;
  nodeName: string;
  /** 该轮是否为流程回退（含驳回 / 退回动作，来自后端 round.isReturn） */
  isReturn: boolean;
  tags: StepTag[];
  time: string;
  members: StepPerson[];
  records: RoundRecordView[];
}

type TimelineStep = RecordStep | RoundStep;

const loading = ref(false);
const error = ref('');
const detail = ref<FlowDetail | null>(null);

const heading = computed(() => (props.title && props.title.trim()) || '审批记录');

async function load(): Promise<void> {
  error.value = '';
  if (!props.formId || !props.recordId) {
    detail.value = null;
    return;
  }
  loading.value = true;
  try {
    detail.value = await fetchRecordFlowDetail(props.formId, props.recordId);
  } catch (err) {
    detail.value = null;
    error.value = err instanceof ApiError || err instanceof Error ? err.message : '审批记录加载失败';
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.formId, props.recordId, props.flowInstanceId, props.refreshSeq] as const,
  () => {
    void load();
  },
  { immediate: true },
);

const APPROVER_SOURCE_LABELS: Record<string, string> = {
  user: '指定成员',
  role: '角色',
  dept: '指定组织',
  deptLeader: '发起人部门负责人',
  initiatorSelect: '发起人自选',
};

function actionTone(action: string): TagTone {
  if (action === 'approve') return 'success';
  if (action === 'reject') return 'danger';
  if (
    action === 'withdraw' ||
    action === 'withdraw_approve' ||
    action === 'transfer_revoke' ||
    action === 'transfer_return'
  ) {
    return 'warning';
  }
  return 'info';
}

function multiModeTag(node: FlowProgressItem | undefined): StepTag | null {
  const label = node?.multiMode ? flowMultiModeLabel(node.multiMode) : '';
  return label ? { text: label, tone: 'violet' } : null;
}

function branchHintOf(preview: FlowNodePreview | undefined): string {
  if (!preview || preview.outEdgeCount <= 1) {
    return '';
  }
  const next = preview.nextNodeName ? ` →「${preview.nextNodeName}」` : '';
  return `出线 ${preview.outEdgeCount} 条 · 按审批结果流转（仅预览主路径${next}）`;
}

function emptyStep(
  base: Partial<RecordStep> & Pick<RecordStep, 'key' | 'kind' | 'status' | 'nodeId' | 'nodeName'>,
): RecordStep {
  return {
    tags: [],
    sub: '',
    time: '',
    actorName: '',
    actionTag: null,
    comment: '',
    rejectTarget: '',
    people: [],
    pendingPeople: [],
    records: [],
    stackPending: '',
    multiProgress: null,
    sourceLabel: '',
    sourceNames: '',
    approvers: [],
    unresolved: '',
    endHint: '',
    branchHint: '',
    ...base,
  };
}

/** 任务状态语义色：已同意（成功）/ 待处理（警示）/ 已驳回（危险）/ 已转交（品牌）/ 未处理（中性） */
function taskTone(status: string): TagTone {
  if (status === 'approved') return 'success';
  if (status === 'pending') return 'warning';
  if (status === 'rejected') return 'danger';
  if (status === 'transferred') return 'brand';
  return 'info';
}

function personOf(key: string, name: string, status: string, time: string): StepPerson {
  return {
    key,
    name,
    status,
    done: status === 'approved',
    statusText: flowTaskStatusLabel(status),
    tone: taskTone(status),
    time,
  };
}

/** 轮次内动作记录视图（已结束轮次卡与当前节点卡共用同一转换口径） */
function roundRecordViews(records: FlowRoundItem['records']): RoundRecordView[] {
  return records.map((record) => {
    const buttonName = record.buttonLabel || flowActionLabel(record.action);
    let targetText = '';
    let isTransfer = false;
    if (record.action === 'reject' && record.targetNodeName) {
      targetText = `出线按钮「${buttonName}」→ 目标节点：${record.targetNodeName}`;
    } else if (record.action === 'transfer' && record.targetUserName) {
      targetText = `转交给：${record.targetUserName}`;
      isTransfer = true;
    } else if (record.action === 'transfer_revoke' && record.targetUserName) {
      targetText = `撤回对 ${record.targetUserName} 的转交`;
      isTransfer = true;
    } else if (record.action === 'transfer_return' && record.targetUserName) {
      targetText = `退回给：${record.targetUserName}`;
      isTransfer = true;
    }
    return {
      key: `record-${record.id}`,
      actorName: record.operatorName || '—',
      actionText: buttonName,
      actionTone: actionTone(record.action),
      comment: record.comment ?? '',
      targetText,
      isTransfer,
      time: record.createdAt ?? '',
    };
  });
}

/** 已结束轮次卡：按「节点 + 轮次」聚合人员状态、动作记录、回退目标与结束时间 */
function roundStep(round: FlowRoundItem, showRoundNo: boolean): RoundStep {
  const tags: StepTag[] = [];
  if (showRoundNo) {
    tags.push({ text: `第 ${round.round} 轮`, tone: 'info' });
  }
  const modeLabel = flowMultiModeLabel(round.multiMode);
  if (modeLabel) {
    tags.push({ text: modeLabel, tone: 'violet' });
  }
  if (round.isReturn) {
    tags.push({ text: '流程回退', tone: 'danger' });
  }
  const members = round.members.map((member) =>
    personOf(
      `task-${member.taskId}`,
      member.assigneeName || `#${member.assigneeId}`,
      member.status,
      member.completedAt ?? '',
    ),
  );
  const records = roundRecordViews(round.records);
  return {
    key: `round-${round.nodeId}-${round.round}`,
    kind: 'round',
    status: 'done',
    nodeId: round.nodeId,
    nodeName: round.nodeName,
    isReturn: round.isReturn,
    tags,
    time: round.endedAt ?? round.startedAt ?? '',
    members,
    records,
  };
}

const steps = computed<TimelineStep[]>(() => {
  const data = detail.value;
  if (!data) {
    return [];
  }
  const progressById = new Map(data.progress.map((item) => [item.nodeId, item]));
  const previewById = new Map((data.nodePreviews ?? []).map((item) => [item.nodeId, item]));
  const rounds = data.rounds ?? [];
  const maxRoundByNode = new Map<string, number>();
  for (const round of rounds) {
    maxRoundByNode.set(round.nodeId, Math.max(maxRoundByNode.get(round.nodeId) ?? 0, round.round));
  }
  const result: TimelineStep[] = [];

  // 1) 发起人提交（开始节点）也算一步
  const startNode = data.progress.find((item) => item.nodeType === 'start');
  result.push(
    emptyStep({
      key: 'submit',
      kind: 'submit',
      status: 'done',
      nodeId: startNode?.nodeId ?? 'start',
      nodeName: startNode?.nodeName || '发起申请',
      tags: [{ text: '开始节点', tone: 'brand' }],
      time: data.instance.startedAt ?? '',
      actorName: data.instance.initiatorName || '发起人',
      actionTag: { text: '提交', tone: 'brand' },
    }),
  );

  // 2) 已结束轮次卡（按进入时间排序）：同一节点同轮的动作归同一张卡；当前活动轮由下方当前节点卡展示
  for (const round of rounds) {
    if (round.endedAt === null) {
      continue;
    }
    result.push(roundStep(round, (maxRoundByNode.get(round.nodeId) ?? 1) > 1));
  }

  // 3) 当前节点：只取本轮任务；「待审批人名单 · 共 N 人」N = 本轮剩余待处理人数
  if (data.instance.status === 'running' && data.instance.currentNodeId) {
    const nodeId = data.instance.currentNodeId;
    const node = progressById.get(nodeId);
    const mode = multiModeTag(node);
    const nodeRounds = rounds.filter((round) => round.nodeId === nodeId);
    const activeRound = nodeRounds.find((round) => round.endedAt === null) ?? nodeRounds[nodeRounds.length - 1];
    const currentRoundNo =
      activeRound?.round ||
      Math.max(0, ...data.tasks.filter((task) => task.nodeId === nodeId).map((task) => task.round)) ||
      1;
    const members = activeRound
      ? activeRound.members
      : data.tasks
          .filter((task) => task.nodeId === nodeId && task.round === currentRoundNo)
          .map((task) => ({
            taskId: task.id,
            assigneeId: task.assigneeId,
            assigneeName: task.assigneeName,
            status: task.status,
            comment: task.comment,
            completedAt: task.completedAt,
          }));
    const people: StepPerson[] = members.map((member) =>
      personOf(
        `task-${member.taskId}`,
        member.assigneeName || `#${member.assigneeId}`,
        member.status,
        member.completedAt ?? '',
      ),
    );
    const pendingPeople = people.filter((person) => person.status === 'pending');
    const pendingNames = pendingPeople.map((person) => person.name);
    const stackPending =
      people.length === 0 ? '' : pendingNames.length === 0 ? '全部已处理' : `当前待${pendingNames.join('、')}签署`;
    const showRoundNo = (maxRoundByNode.get(nodeId) ?? currentRoundNo) > 1;
    const currentTags: StepTag[] = [{ text: '当前节点', tone: 'warning' }];
    if (showRoundNo) {
      currentTags.push({ text: `第 ${currentRoundNo} 轮`, tone: 'info' });
    }
    if (mode) {
      currentTags.push(mode);
    }
    result.push(
      emptyStep({
        key: `current-${nodeId}`,
        kind: 'current',
        status: 'current',
        nodeId,
        nodeName: node?.nodeName || data.instance.currentNodeName || '当前节点',
        tags: currentTags,
        time: '待审批',
        people,
        pendingPeople,
        records: activeRound ? roundRecordViews(activeRound.records) : [],
        stackPending,
        multiProgress:
          mode?.text === '会签' ? { done: people.filter((person) => person.done).length, total: people.length } : null,
        branchHint: branchHintOf(previewById.get(nodeId)),
      }),
    );

    // 4) 未来节点：只预览主路径，多分支标注「按审批结果流转」
    for (const item of data.progress) {
      if (item.status !== 'pending') {
        continue;
      }
      const preview = previewById.get(item.nodeId);
      const itemMode = multiModeTag(item);
      const tags: StepTag[] = [{ text: '未来节点', tone: 'info' }, ...(itemMode ? [itemMode] : [])];
      if (item.nodeType === 'end') {
        result.push(
          emptyStep({
            key: `future-${item.nodeId}`,
            kind: 'future',
            status: 'future',
            nodeId: item.nodeId,
            nodeName: item.nodeName,
            tags,
            sub: '主路径终点',
            time: '待流转',
            endHint: '审批通过后自动办结归档',
          }),
        );
        continue;
      }
      result.push(
        emptyStep({
          key: `future-${item.nodeId}`,
          kind: 'future',
          status: 'future',
          nodeId: item.nodeId,
          nodeName: item.nodeName,
          tags,
          time: '待流转',
          sourceLabel: preview?.approverSource ? (APPROVER_SOURCE_LABELS[preview.approverSource] ?? '') : '',
          sourceNames: (preview?.sourceNames ?? []).join('、'),
          approvers: preview?.approvers ?? [],
          unresolved: preview ? (preview.unresolvedReason ?? '') : '审批人待流转时确定',
          branchHint: branchHintOf(preview),
        }),
      );
    }
  }

  return result;
});

function statusTone(status: string): TagTone {
  if (status === 'approved') return 'success';
  if (status === 'running') return 'warning';
  if (status === 'rejected') return 'danger';
  return 'info';
}

function dotClass(step: TimelineStep): string {
  if (step.kind === 'round') {
    return step.isReturn ? 'is-reject' : 'is-done';
  }
  if (step.status === 'current') return 'is-current';
  if (step.status === 'future') return 'is-future';
  return step.actionTag?.tone === 'danger' ? 'is-reject' : 'is-done';
}

function dotIcon(step: TimelineStep): 'check' | 'back' {
  if (step.kind === 'round') {
    return step.isReturn ? 'back' : 'check';
  }
  return step.actionTag?.tone === 'danger' ? 'back' : 'check';
}

function progressPercent(step: RecordStep): string {
  if (!step.multiProgress || step.multiProgress.total === 0) {
    return '0%';
  }
  return `${Math.round((step.multiProgress.done / step.multiProgress.total) * 100)}%`;
}
</script>

<template>
  <section class="approval-record" data-testid="approval-record">
    <header class="ar-header">
      <h4 class="ar-heading" data-testid="approval-record-title">{{ heading }}</h4>
      <template v-if="detail">
        <span class="ar-tag" :class="`tone-${statusTone(detail.instance.status)}`" data-testid="approval-record-status">
          {{ flowStatusLabel(detail.instance.status) }}
        </span>
        <span class="ar-flow-name" data-testid="approval-record-flow-name">{{ detail.instance.flowName }}</span>
      </template>
    </header>

    <el-alert
      v-if="error"
      :title="error"
      type="error"
      show-icon
      :closable="false"
      data-testid="approval-record-error"
    />
    <div
      v-else-if="!props.recordId || !detail"
      class="ar-empty"
      :data-testid="loading ? 'approval-record-loading' : 'approval-record-empty'"
    >
      <template v-if="loading">加载中…</template>
      <template v-else>
        <svg class="ar-empty-art" viewBox="0 0 132 104" aria-hidden="true">
          <path class="art-line" d="M12 76c18-8 28 8 46 0s34-12 62 0" stroke-dasharray="4 4" />
          <rect class="art-surface" x="34" y="14" width="62" height="76" rx="8" />
          <rect class="art-soft" x="52" y="7" width="26" height="13" rx="4" />
          <path class="art-line" d="M46 33h34M46 44h24" />
          <circle class="art-done" cx="48" cy="62" r="4" />
          <circle class="art-hollow" cx="66" cy="62" r="4" />
          <circle class="art-hollow" cx="84" cy="62" r="4" />
          <path class="art-line" d="M52 62h10M70 62h10" />
          <circle class="art-accent" cx="108" cy="28" r="14" />
          <path class="art-brand-line" d="M108 22v12M102 28h12" />
        </svg>
        <p class="ar-empty-title">
          {{ props.recordId ? '暂无审批记录，尚未提交审批' : '保存记录并提交审批后显示审批进度与历史' }}
        </p>
        <p v-if="props.recordId" class="ar-empty-desc">
          保存记录并点击「提交审批」后，这里将按纵向步骤条展示审批进度、审批备注与完整时间留痕。
        </p>
      </template>
    </div>

    <ol v-else class="ar-timeline" data-testid="approval-record-timeline">
      <li
        v-for="step in steps"
        :key="step.key"
        class="ar-item"
        :data-status="step.status"
        :data-kind="step.kind"
        :data-node-name="step.nodeName"
        data-testid="approval-record-step"
      >
        <div class="ar-rail">
          <span class="ar-dot" :class="dotClass(step)">
            <ArIcon v-if="step.status === 'done'" :name="dotIcon(step)" :size="12" />
          </span>
        </div>

        <article
          class="ar-card"
          :class="{ 'is-current': step.status === 'current', 'is-future': step.status === 'future' }"
        >
          <div class="ar-head">
            <div class="ar-title-wrap">
              <h4 class="ar-step-title">{{ step.nodeName }}</h4>
              <span v-for="tag in step.tags" :key="tag.text" class="ar-tag" :class="`tone-${tag.tone}`">{{
                tag.text
              }}</span>
              <span v-if="step.kind !== 'round' && step.sub" class="ar-sub">{{ step.sub }}</span>
            </div>
            <span class="ar-time">
              <ArIcon name="clock" :size="12" />
              <template v-if="step.time">{{ step.time }}</template>
            </span>
          </div>

          <!-- 发起人提交：头像 + 姓名 + 提交标记 -->
          <template v-if="step.kind === 'submit'">
            <div class="ar-actor">
              <span class="ar-avatar" :style="{ background: avatarColor(step.actorName) }">{{
                avatarInitial(step.actorName)
              }}</span>
              <span class="ar-actor-name">{{ step.actorName }}</span>
              <span class="ar-spacer"></span>
              <span
                v-if="step.actionTag"
                class="ar-tag"
                :class="`tone-${step.actionTag.tone}`"
                data-testid="approval-record-step-action"
              >
                {{ step.actionTag.text }}
              </span>
            </div>
          </template>

          <!-- 已结束轮次卡：该轮人员任务状态（已同意 / 未处理 / 已驳回 / 已转交）+ 该轮动作记录 + 回退目标 -->
          <template v-if="step.kind === 'round'">
            <div v-if="step.members.length > 0" class="ar-chips ar-round-members">
              <span
                v-for="person in step.members"
                :key="person.key"
                class="ar-chip"
                :class="{ 'is-done': person.done, 'is-muted': person.status === 'cancelled' }"
                data-testid="approval-record-round-member"
              >
                <span class="ar-avatar is-sm" :style="{ background: avatarColor(person.name) }">{{
                  avatarInitial(person.name)
                }}</span>
                <span class="ar-chip-name">{{ person.name }}</span>
                <span class="ar-tag" :class="`tone-${person.tone}`">{{ person.statusText }}</span>
                <span v-if="person.time" class="ar-chip-time">{{ person.time }}</span>
              </span>
            </div>
          </template>

          <!-- 当前节点：待审批人头像叠层（本轮待处理）+ 或签 / 会签标记（会签 x/y 进度按本轮） -->

          <template v-if="step.kind === 'current'">
            <div class="ar-current">
              <div class="ar-stack">
                <div class="ar-avatar-stack">
                  <span
                    v-for="person in step.pendingPeople.slice(0, 4)"
                    :key="person.key"
                    class="ar-avatar"
                    :style="{ background: avatarColor(person.name) }"
                    >{{ avatarInitial(person.name) }}</span
                  >
                </div>
                <div>
                  <div class="ar-stack-title">待审批人名单 · 共 {{ step.pendingPeople.length }} 人</div>
                  <div v-if="step.stackPending" class="ar-stack-sub">{{ step.stackPending }}</div>
                </div>
              </div>
              <div v-if="step.multiProgress" class="ar-progress" data-testid="approval-record-countersign">
                <div class="ar-progress-head">
                  <span>会签完成进度</span>
                  <strong>{{ step.multiProgress.done }} / {{ step.multiProgress.total }}</strong>
                </div>
                <div
                  class="ar-progress-track"
                  role="progressbar"
                  :aria-valuenow="step.multiProgress.done"
                  aria-valuemin="0"
                  :aria-valuemax="step.multiProgress.total"
                  :aria-label="`会签完成 ${step.multiProgress.done}/${step.multiProgress.total}`"
                >
                  <div class="ar-progress-fill" :style="{ width: progressPercent(step) }"></div>
                </div>
              </div>
            </div>
            <div v-if="step.people.length > 0" class="ar-chips">
              <span
                v-for="person in step.people"
                :key="person.key"
                class="ar-chip"
                :class="{ 'is-done': person.done }"
                data-testid="approval-record-current-approver"
              >
                <span class="ar-avatar is-sm" :style="{ background: avatarColor(person.name) }">{{
                  avatarInitial(person.name)
                }}</span>
                <span class="ar-chip-name">{{ person.name }}</span>
                <span class="ar-tag" :class="`tone-${person.tone}`">{{ person.statusText }}</span>
                <span v-if="person.time" class="ar-chip-time">{{ person.time }}</span>
              </span>
            </div>
          </template>

          <!-- 本轮动作记录：已结束轮次卡与当前节点卡共用同一展示（操作人、动作标签、审批备注、转交 / 退回目标） -->
          <template v-if="step.kind === 'round' || step.kind === 'current'">
            <div v-for="record in step.records" :key="record.key" class="ar-round-record">
              <div class="ar-actor">
                <span class="ar-avatar" :style="{ background: avatarColor(record.actorName) }">{{
                  avatarInitial(record.actorName)
                }}</span>
                <span class="ar-actor-name">{{ record.actorName }}</span>
                <span class="ar-spacer"></span>
                <span class="ar-tag" :class="`tone-${record.actionTone}`" data-testid="approval-record-step-action">{{
                  record.actionText
                }}</span>
              </div>
              <div v-if="record.comment" class="ar-comment" data-testid="approval-record-step-comment">
                <span class="ar-comment-label">审批备注</span>
                <span>{{ record.comment }}</span>
              </div>
              <div
                v-if="record.targetText"
                class="ar-reject-target"
                :class="{ 'is-transfer': record.isTransfer }"
                data-testid="approval-record-reject-target"
              >
                <ArIcon :name="record.isTransfer ? 'userPlus' : 'back'" :size="13" />
                <span>{{ record.targetText }}</span>
              </div>
            </div>
          </template>

          <!-- 未来节点：按流程定义预解析审批人（角色 / 组织展开为名单；发起人自选显示「提交时指定」） -->
          <template v-if="step.kind === 'future'">
            <div v-if="step.sourceLabel" class="ar-resolve" data-testid="approval-record-resolve-source">
              <span>审批人来源</span>
              <span class="ar-tag tone-brand">{{ step.sourceLabel }}</span>
              <strong v-if="step.sourceNames">{{ step.sourceNames }}</strong>
              <span v-if="step.approvers.length > 0">· 已展开 {{ step.approvers.length }} 人</span>
            </div>
            <div v-if="step.approvers.length > 0" class="ar-chips">
              <span
                v-for="person in step.approvers"
                :key="person.userId"
                class="ar-chip"
                data-testid="approval-record-approver"
              >
                <span class="ar-avatar is-sm" :style="{ background: avatarColor(person.name) }">{{
                  avatarInitial(person.name)
                }}</span>
                <span class="ar-chip-name">{{ person.name }}</span>
              </span>
            </div>
            <div v-if="step.unresolved" class="ar-future-box" data-testid="approval-record-assign-later">
              <span class="ar-assign">
                <ArIcon name="userPlus" :size="13" />
                <span>{{ step.unresolved }}</span>
              </span>
              <span class="ar-future-note">提交表单时由发起人圈定</span>
            </div>
            <div v-if="step.endHint" class="ar-future-box">
              <span class="ar-assign">
                <ArIcon name="flag" :size="13" />
                <span>{{ step.endHint }}</span>
              </span>
              <span class="ar-tag tone-info">无需审批人</span>
            </div>
          </template>

          <div
            v-if="step.kind !== 'round' && step.branchHint"
            class="ar-branch-hint"
            data-testid="approval-record-branch-hint"
          >
            <ArIcon name="branch" :size="13" />
            <span>{{ step.branchHint }}</span>
          </div>
        </article>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.approval-record {
  width: 100%;
  min-width: 0;
  /* form-create 将无 field 的自定义组件直接放在 .fc-form-row flex 行内，需占满整行避免收缩到内容宽度 */
  flex: 1 1 100%;
  box-sizing: border-box;
  margin-bottom: 14px;
  padding: 10px 12px 12px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.ar-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}

.ar-heading {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--lc-text);
}

.ar-flow-name {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.ar-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 20px;
  padding: 1px 7px;
  border: 1px solid transparent;
  border-radius: var(--lc-radius-sm);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}

.ar-tag.tone-success {
  background: var(--lc-success-soft);
  border-color: var(--lc-success-border);
  color: var(--lc-success-text);
}

.ar-tag.tone-danger {
  background: var(--lc-danger-bg);
  border-color: var(--lc-danger-border);
  color: var(--lc-danger-text);
}

.ar-tag.tone-warning {
  background: var(--lc-signal-soft);
  border-color: var(--lc-signal-ring);
  color: var(--lc-signal-text);
}

.ar-tag.tone-brand {
  background: var(--lc-brand-soft);
  border-color: var(--lc-brand-border);
  color: var(--lc-brand);
}

.ar-tag.tone-violet {
  background: var(--lc-violet-soft);
  border-color: var(--lc-violet-border);
  color: var(--lc-violet);
}

.ar-tag.tone-info {
  background: var(--lc-surface-raised);
  border-color: var(--lc-border-strong);
  color: var(--lc-text-2);
}

.ar-icon {
  flex: none;
}

/* ---------- 空态 ---------- */
.ar-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 20px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--lc-text-muted);
}

.ar-empty-art {
  width: 120px;
  height: 96px;
}

.ar-empty-art .art-surface {
  fill: var(--lc-surface-raised);
  stroke: var(--lc-border-strong);
}

.ar-empty-art .art-soft {
  fill: var(--lc-surface-sunken);
  stroke: var(--lc-border);
}

.ar-empty-art .art-line {
  fill: none;
  stroke: var(--lc-border-strong);
  stroke-width: 1.5;
}

.ar-empty-art .art-done {
  fill: var(--lc-success);
}

.ar-empty-art .art-hollow {
  fill: var(--lc-surface);
  stroke: var(--lc-border-strong);
  stroke-width: 2;
}

.ar-empty-art .art-accent {
  fill: var(--lc-brand-soft);
  stroke: var(--lc-brand);
  stroke-width: 1.5;
}

.ar-empty-art .art-brand-line {
  fill: none;
  stroke: var(--lc-brand);
  stroke-width: 2;
  stroke-linecap: round;
}

.ar-empty-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--lc-text);
}

.ar-empty-desc {
  margin: 0;
  max-width: 340px;
  font-size: 12px;
  line-height: 1.8;
  color: var(--lc-text-3);
}

/* ---------- 纵向步骤条 ---------- */
.ar-timeline {
  margin: 0;
  padding: 2px 0 0;
  list-style: none;
}

.ar-item {
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr);
  column-gap: 12px;
  padding-bottom: 12px;
}

.ar-rail {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: center;
}

.ar-item:not(:last-child) .ar-rail::after {
  content: '';
  position: absolute;
  top: 26px;
  bottom: -13px;
  width: 2px;
  border-radius: 2px;
  background: var(--lc-border);
}

.ar-dot {
  position: relative;
  z-index: 1;
  display: grid;
  flex: none;
  place-items: center;
  width: 22px;
  height: 22px;
  margin-top: 8px;
  border: 1px solid transparent;
  border-radius: 50%;
}

.ar-dot.is-done {
  background: var(--lc-success-soft);
  border-color: var(--lc-success-border);
  color: var(--lc-success-text);
}

.ar-dot.is-reject {
  background: var(--lc-danger-bg);
  border-color: var(--lc-danger-border);
  color: var(--lc-danger-text);
}

.ar-dot.is-future {
  width: 18px;
  height: 18px;
  margin-top: 10px;
  background: var(--lc-surface);
  border: 2px solid var(--lc-border-strong);
}

.ar-dot.is-current {
  width: 24px;
  height: 24px;
  background: var(--lc-signal-soft);
  border: 2px solid var(--lc-signal);
  animation: ar-matte-pulse 2.6s ease-out infinite;
}

.ar-dot.is-current::after {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--lc-signal);
}

@keyframes ar-matte-pulse {
  0% {
    box-shadow: 0 0 0 0 var(--lc-signal-ring);
  }

  70% {
    box-shadow: 0 0 0 7px transparent;
  }

  100% {
    box-shadow: 0 0 0 0 transparent;
  }
}

.ar-card {
  position: relative;
  min-width: 0;
  padding: 11px 13px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-lg);
  background: var(--lc-surface);
}

.ar-card.is-current {
  border-color: var(--lc-signal-ring);
  box-shadow: 0 0 0 3px var(--lc-signal-soft);
}

.ar-card.is-current::before {
  content: '';
  position: absolute;
  top: 12px;
  bottom: 12px;
  left: -1px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--lc-signal);
}

.ar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}

.ar-title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.ar-step-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--lc-text);
}

.ar-sub {
  font-size: 11px;
  color: var(--lc-text-3);
}

.ar-time {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--lc-text-3);
}

.ar-actor {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ar-avatar {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 1.5px solid var(--lc-surface);
  border-radius: 50%;
  font-size: 11px;
  font-weight: 700;
  color: var(--lc-avatar-text);
}

.ar-avatar.is-sm {
  width: 22px;
  height: 22px;
  font-size: 10px;
}

.ar-actor-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--lc-text);
}

.ar-spacer {
  flex: 1;
}

.ar-comment {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 8px;
  padding: 8px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface-sunken);
  font-size: 12px;
  line-height: 1.7;
  color: var(--lc-text-2);
  overflow-wrap: anywhere;
}

.ar-comment-label {
  flex: none;
  margin-top: 2px;
  padding-right: 8px;
  border-right: 1px solid var(--lc-border-strong);
  font-size: 11px;
  color: var(--lc-text-3);
}

.ar-reject-target {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  font-size: 11px;
  color: var(--lc-danger-text);
  flex-wrap: wrap;
}

/* ---------- 当前节点 ---------- */
.ar-current {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 11px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-raised);
  flex-wrap: wrap;
}

.ar-stack {
  display: flex;
  align-items: center;
  gap: 11px;
}

.ar-avatar-stack {
  display: flex;
  padding-left: 6px;
}

.ar-avatar-stack .ar-avatar {
  margin-left: -6px;
}

.ar-stack-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--lc-text);
}

.ar-stack-sub {
  margin-top: 1px;
  font-size: 11px;
  color: var(--lc-text-3);
}

.ar-progress {
  min-width: 190px;
  flex: 0 1 230px;
}

.ar-progress-head {
  display: flex;
  justify-content: space-between;
  margin-bottom: 5px;
  font-size: 11px;
  color: var(--lc-text-3);
}

.ar-progress-head strong {
  font-size: 11.5px;
  color: var(--lc-signal-text);
}

.ar-progress-track {
  height: 6px;
  overflow: hidden;
  border: 1px solid var(--lc-border);
  border-radius: 4px;
  background: var(--lc-surface-sunken);
}

.ar-progress-fill {
  height: 100%;
  background: var(--lc-signal);
}

.ar-chips {
  display: flex;
  gap: 7px;
  margin-top: 9px;
  flex-wrap: wrap;
}

.ar-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px 4px 5px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface);
}

.ar-chip.is-done {
  border-color: var(--lc-success-border);
  background: var(--lc-success-soft);
}

.ar-chip-name {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--lc-text);
}

.ar-chip-time {
  font-size: 10.5px;
  color: var(--lc-text-3);
}

/* ---------- 未来节点 ---------- */
.ar-resolve {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--lc-text-3);
  flex-wrap: wrap;
}

.ar-resolve strong {
  font-weight: 600;
  color: var(--lc-text-2);
}

.ar-future-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 8px;
  padding: 9px 11px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius);
  background: var(--lc-surface-sunken);
  font-size: 11.5px;
  color: var(--lc-text-2);
  flex-wrap: wrap;
}

.ar-assign {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--lc-brand);
}

.ar-future-note {
  font-size: 11px;
  color: var(--lc-text-3);
}

.ar-branch-hint {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 9px;
  font-size: 11px;
  color: var(--lc-text-3);
  flex-wrap: wrap;
}

/* ---------- 已结束轮次卡 ---------- */
.ar-round-members {
  margin-top: 0;
}

.ar-chip.is-muted {
  border-color: var(--lc-border);
  background: var(--lc-surface-sunken);
}

.ar-chip.is-muted .ar-chip-name {
  color: var(--lc-text-2);
}

.ar-current + .ar-round-record,
.ar-chips + .ar-round-record,
.ar-round-record + .ar-round-record {
  margin-top: 9px;
  padding-top: 9px;
  border-top: 1px dashed var(--lc-border);
}

.ar-reject-target.is-transfer {
  color: var(--lc-text-2);
}
</style>
