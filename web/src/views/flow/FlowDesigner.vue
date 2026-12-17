<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { ElMessage } from 'element-plus';
import LogicFlow, { CircleNode, CircleNodeModel, RectNode, RectNodeModel } from '@logicflow/core';
import '@logicflow/core/es/style/index.css';
import { createFlow, fetchFlowFormOptions, updateFlow } from '@/api/flows';
import { fetchFormUserOptions } from '@/api/forms';
import { ApiError } from '@/api/http';
import type {
  ApproverConfig,
  FlowDefinition,
  FlowEdge,
  FlowFormOption,
  FlowItem,
  FlowNode,
  FlowNodeType,
  FlowPayload,
  FormUserOption,
} from '@/types/api';

/**
 * 流程设计器：基于 LogicFlow 画布（ADR-0004）。
 * - 左侧调色板：可点击或拖入画布添加「开始 / 审批 / 结束」节点，以及「连线」工具（依次点击起点、终点节点连线）；
 *   也可直接从节点锚点拖拽连线；
 * - 右侧属性面板：节点名称；审批节点配置审批人（#13 仅「指定成员」，可选一名或多名启用用户）；
 * - 保存时提交流程名称、绑定表单与规范化 JSON DSL，由后端做结构校验（开始/结束各 1、可达性、审批人配置等）。
 */
const props = defineProps<{
  flow: FlowItem | null;
}>();

const emit = defineEmits<{
  (event: 'saved'): void;
  (event: 'cancel'): void;
}>();

const NODE_TYPE_TO_LF: Record<FlowNodeType, string> = {
  start: 'flow-start',
  approval: 'flow-approval',
  end: 'flow-end',
};

const DEFAULT_NODE_NAME: Record<FlowNodeType, string> = {
  start: '开始',
  approval: '审批',
  end: '结束',
};

const DRAG_MIME = 'application/x-lingcraft-flow-node';

/** 节点外层 <g> 上的稳定定位属性（供样式与自动化测试定位画布节点；随节点文本/类型渲染） */
function outerNodeAttributes(type: FlowNodeType, text: unknown): Record<string, string> {
  const value =
    typeof text === 'string'
      ? text
      : text && typeof text === 'object' && typeof (text as { value?: unknown }).value === 'string'
        ? (text as { value: string }).value
        : '';
  return { 'data-testid': 'flow-node', 'data-node-type': type, 'data-node-name': value };
}

/** 开始节点样式（圆形、绿色） */
class FlowStartModel extends CircleNodeModel {
  setAttributes(): void {
    this.r = 26;
  }
  getOuterGAttributes() {
    return { className: '', ...outerNodeAttributes('start', this.text) };
  }
  getNodeStyle() {
    return { ...super.getNodeStyle(), fill: '#dcfce7', stroke: '#16a34a', strokeWidth: 2 };
  }
  getTextStyle() {
    return { ...super.getTextStyle(), color: '#14532d', fontSize: 12 };
  }
}
class FlowStartView extends CircleNode {}

/** 审批节点样式（圆角矩形、琥珀色） */
class FlowApprovalModel extends RectNodeModel {
  setAttributes(): void {
    this.width = 120;
    this.height = 46;
    this.radius = 8;
  }
  getOuterGAttributes() {
    return { className: '', ...outerNodeAttributes('approval', this.text) };
  }
  getNodeStyle() {
    return { ...super.getNodeStyle(), fill: '#fef3c7', stroke: '#d97706', strokeWidth: 2 };
  }
  getTextStyle() {
    return { ...super.getTextStyle(), color: '#78350f', fontSize: 13 };
  }
}
class FlowApprovalView extends RectNode {}

/** 结束节点样式（圆形、红色） */
class FlowEndModel extends CircleNodeModel {
  setAttributes(): void {
    this.r = 26;
  }
  getOuterGAttributes() {
    return { className: '', ...outerNodeAttributes('end', this.text) };
  }
  getNodeStyle() {
    return { ...super.getNodeStyle(), fill: '#fee2e2', stroke: '#dc2626', strokeWidth: 2 };
  }
  getTextStyle() {
    return { ...super.getTextStyle(), color: '#7f1d1d', fontSize: 12 };
  }
}
class FlowEndView extends CircleNode {}

interface SelectedNodeState {
  id: string;
  type: FlowNodeType;
  name: string;
  approverUserIds: number[];
}

interface SelectedEdgeState {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
}

const name = ref(props.flow?.name ?? '');
const formId = ref<number | null>(props.flow?.formId ?? null);
const forms = ref<FlowFormOption[]>([]);
const users = ref<FormUserOption[]>([]);
const saving = ref(false);
const errorMessage = ref('');
const hint = ref('');
const canvasRef = ref<HTMLDivElement | null>(null);
const lfRef = shallowRef<LogicFlow | null>(null);

const selectedNode = ref<SelectedNodeState | null>(null);
const selectedEdge = ref<SelectedEdgeState | null>(null);
const nodeNameDraft = ref('');
const approverDraft = ref<number[]>([]);
const edgeMode = ref(false);
const edgeSourceId = ref<string | null>(null);

let resizeObserver: ResizeObserver | null = null;

function lfTypeToNodeType(type: string): FlowNodeType {
  if (type === 'flow-start') return 'start';
  if (type === 'flow-end') return 'end';
  return 'approval';
}

function readApproverIds(raw: unknown): number[] {
  if (!raw || typeof raw !== 'object') return [];
  const config = raw as ApproverConfig;
  if (config.type !== 'users' || !Array.isArray(config.userIds)) return [];
  return config.userIds.filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0);
}

function readNodeText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    const value = (raw as { value?: unknown }).value;
    if (typeof value === 'string') return value;
  }
  return '';
}

function existingNodeNames(): Set<string> {
  const lf = lfRef.value;
  const names = new Set<string>();
  if (!lf) return names;
  for (const model of lf.graphModel.nodes) {
    names.add(readNodeText(model.text).trim());
  }
  return names;
}

function nextNodeName(type: FlowNodeType): string {
  const base = DEFAULT_NODE_NAME[type];
  const used = existingNodeNames();
  if (!used.has(base)) return base;
  let index = 2;
  while (used.has(`${base}${index}`)) index += 1;
  return `${base}${index}`;
}

/** 点击调色板新增节点：按节点数量自动错开摆放，便于画布上一次排开 */
function nextNodePosition(): { x: number; y: number } {
  const lf = lfRef.value;
  const count = lf ? lf.graphModel.nodes.length : 0;
  return { x: 80 + count * 140, y: 150 };
}

function addNode(type: FlowNodeType, position?: { x: number; y: number }): void {
  const lf = lfRef.value;
  if (!lf) return;
  const pos = position ?? nextNodePosition();
  const nodeName = nextNodeName(type);
  const properties = type === 'approval' ? { approver: { type: 'users', userIds: [] as number[] } } : {};
  const model = lf.addNode({
    type: NODE_TYPE_TO_LF[type],
    x: pos.x,
    y: pos.y,
    text: nodeName,
    properties,
  });
  selectNode(model.id);
  hint.value = '';
}

function clearSelection(): void {
  selectedNode.value = null;
  selectedEdge.value = null;
  nodeNameDraft.value = '';
  approverDraft.value = [];
  lfRef.value?.clearSelectElements();
}

function selectNode(id: string): void {
  const lf = lfRef.value;
  if (!lf) return;
  const model = lf.getNodeModelById(id);
  if (!model) return;
  const type = lfTypeToNodeType(model.type);
  lf.clearSelectElements();
  lf.selectElementById(id);
  selectedEdge.value = null;
  selectedNode.value = {
    id,
    type,
    name: readNodeText(model.text),
    approverUserIds: readApproverIds((model.properties as { approver?: unknown } | undefined)?.approver),
  };
  nodeNameDraft.value = selectedNode.value.name;
  approverDraft.value = [...selectedNode.value.approverUserIds];
}

function selectEdge(id: string): void {
  const lf = lfRef.value;
  if (!lf) return;
  const model = lf.getEdgeModelById(id);
  if (!model) return;
  lf.clearSelectElements();
  lf.selectElementById(id);
  selectedNode.value = null;
  selectedEdge.value = { id, sourceNodeId: model.sourceNodeId, targetNodeId: model.targetNodeId };
}

function applyNodeName(): void {
  const lf = lfRef.value;
  const current = selectedNode.value;
  if (!lf || !current) return;
  const next = nodeNameDraft.value.trim() || DEFAULT_NODE_NAME[current.type];
  nodeNameDraft.value = next;
  lf.updateText(current.id, next);
  current.name = next;
}

function applyApprover(): void {
  const lf = lfRef.value;
  const current = selectedNode.value;
  if (!lf || !current || current.type !== 'approval') return;
  const userIds = Array.from(new Set(approverDraft.value.filter((id) => Number.isInteger(id) && id > 0)));
  approverDraft.value = userIds;
  current.approverUserIds = [...userIds];
  lf.setProperties(current.id, { approver: { type: 'users', userIds } });
}

function deleteSelected(): void {
  const lf = lfRef.value;
  if (!lf) return;
  if (selectedNode.value) {
    lf.deleteNode(selectedNode.value.id);
    clearSelection();
    hint.value = '';
  } else if (selectedEdge.value) {
    lf.deleteEdge(selectedEdge.value.id);
    clearSelection();
  }
}

function toggleEdgeMode(): void {
  edgeMode.value = !edgeMode.value;
  edgeSourceId.value = null;
  clearSelection();
  hint.value = edgeMode.value ? '连线模式：依次点击起点节点与终点节点' : '';
}

function handleEdgePick(nodeId: string): void {
  const lf = lfRef.value;
  if (!lf) return;
  if (edgeSourceId.value === null) {
    edgeSourceId.value = nodeId;
    lf.clearSelectElements();
    lf.selectElementById(nodeId);
    hint.value = '连线模式：请点击终点节点';
    return;
  }
  if (edgeSourceId.value === nodeId) {
    hint.value = '连线不能连接节点自身，请点击另一个节点';
    return;
  }
  const sourceNodeId = edgeSourceId.value;
  const targetNodeId = nodeId;
  const duplicated = lf.graphModel.edges.some(
    (edge) => edge.sourceNodeId === sourceNodeId && edge.targetNodeId === targetNodeId,
  );
  if (duplicated) {
    hint.value = '已存在相同连线，请选择其它节点';
    return;
  }
  lf.clearSelectElements();
  lf.addEdge({ type: 'polyline', sourceNodeId, targetNodeId });
  edgeMode.value = false;
  edgeSourceId.value = null;
  hint.value = '';
  clearSelection();
}

function onDragStart(event: DragEvent, type: FlowNodeType): void {
  if (!event.dataTransfer) return;
  event.dataTransfer.setData(DRAG_MIME, type);
  event.dataTransfer.effectAllowed = 'move';
}

function onDrop(event: DragEvent): void {
  const lf = lfRef.value;
  const rawType = event.dataTransfer?.getData(DRAG_MIME);
  if (!lf || (rawType !== 'start' && rawType !== 'approval' && rawType !== 'end')) return;
  event.preventDefault();
  const point = lf.getPointByClient({ x: event.clientX, y: event.clientY }).canvasOverlayPosition;
  addNode(rawType, { x: Math.round(point.x), y: Math.round(point.y) });
}

/** 把流程定义（或空）转为 LogicFlow 初始图数据；坐标缺失（0,0）时按顺序自动排开 */
function definitionToGraphData(definition: FlowDefinition | null | undefined) {
  const autoPosition = (index: number) => ({ x: 80 + index * 140, y: 150 });
  const nodes = (definition?.nodes ?? []).map((node, index) => {
    const fallback = autoPosition(index);
    const useAuto = !node.x && !node.y;
    return {
      id: node.id,
      type: NODE_TYPE_TO_LF[node.type],
      x: useAuto ? fallback.x : node.x,
      y: useAuto ? fallback.y : node.y,
      text: node.name,
      properties: node.type === 'approval' ? { approver: node.approver ?? { type: 'users', userIds: [] } } : {},
    };
  });
  const edges = (definition?.edges ?? []).map((edge) => ({
    id: edge.id,
    type: 'polyline',
    sourceNodeId: edge.sourceNodeId,
    targetNodeId: edge.targetNodeId,
  }));
  return { nodes, edges };
}

/** 从画布读取当前流程定义（规范化白名单字段，审批人配置为可辨识联合类型） */
function collectDefinition(lf: LogicFlow): FlowDefinition {
  const nodes: FlowNode[] = lf.graphModel.nodes.map((model) => {
    const type = lfTypeToNodeType(model.type);
    const node: FlowNode = {
      id: model.id,
      type,
      name: readNodeText(model.text).trim() || DEFAULT_NODE_NAME[type],
      x: Math.round(model.x),
      y: Math.round(model.y),
    };
    if (type === 'approval') {
      const approver = readApproverIds((model.properties as { approver?: unknown } | undefined)?.approver);
      node.approver = { type: 'users', userIds: approver };
    }
    return node;
  });
  const edges: FlowEdge[] = lf.graphModel.edges.map((model) => ({
    id: model.id,
    sourceNodeId: model.sourceNodeId,
    targetNodeId: model.targetNodeId,
  }));
  return { version: 1, nodes, edges };
}

function initCanvas(): void {
  const container = canvasRef.value;
  if (!container) return;
  const lf = new LogicFlow({
    container,
    grid: { size: 20, visible: false },
    edgeType: 'polyline',
    stopScrollGraph: true,
    stopZoomGraph: true,
    adjustEdge: false,
    textEdit: false,
    history: true,
  });
  lf.register({ type: 'flow-start', view: FlowStartView, model: FlowStartModel });
  lf.register({ type: 'flow-approval', view: FlowApprovalView, model: FlowApprovalModel });
  lf.register({ type: 'flow-end', view: FlowEndView, model: FlowEndModel });
  lf.on('node:click', (args: { data: { id: string } }) => {
    if (edgeMode.value) {
      handleEdgePick(args.data.id);
      return;
    }
    selectNode(args.data.id);
  });
  lf.on('edge:click', (args: { data: { id: string } }) => {
    if (edgeMode.value) return;
    selectEdge(args.data.id);
  });
  lf.on('blank:click', () => {
    if (edgeMode.value) {
      edgeSourceId.value = null;
      hint.value = '连线模式：请点击起点节点';
      lf.clearSelectElements();
      return;
    }
    clearSelection();
  });
  lfRef.value = lf;
  // 必须先 render 挂载画布（空图也要 render 一次），之后 addNode/addEdge 才会响应式渲染
  const graphData = definitionToGraphData(props.flow?.definition ?? null);
  lf.render(graphData);
  if (graphData.nodes.length > 0) {
    lf.fitView(30, 30);
  }
}

async function loadOptions(): Promise<void> {
  try {
    forms.value = await fetchFlowFormOptions();
  } catch (error) {
    errorMessage.value = error instanceof ApiError ? error.message : '表单候选项加载失败';
  }
  try {
    users.value = await fetchFormUserOptions();
  } catch {
    users.value = [];
  }
}

onMounted(async () => {
  await nextTick();
  initCanvas();
  const container = canvasRef.value;
  if (container && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      const lf = lfRef.value;
      if (lf && container.clientWidth > 0 && container.clientHeight > 0) {
        lf.resize(container.clientWidth, container.clientHeight);
      }
    });
    resizeObserver.observe(container);
  }
  await loadOptions();
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  lfRef.value?.destroy();
  lfRef.value = null;
});

async function handleSave(): Promise<void> {
  const lf = lfRef.value;
  if (!lf || saving.value) return;
  errorMessage.value = '';
  const payload: FlowPayload = {
    name: name.value.trim(),
    formId: formId.value,
    definition: collectDefinition(lf),
  };
  saving.value = true;
  try {
    if (props.flow) {
      await updateFlow(props.flow.id, payload);
    } else {
      await createFlow(payload);
    }
    ElMessage.success('流程已保存');
    emit('saved');
  } catch (error) {
    errorMessage.value = error instanceof ApiError || error instanceof Error ? error.message : '保存失败，请稍后重试';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="flow-designer" data-testid="flow-designer">
    <header class="designer-header">
      <el-input
        v-model="name"
        class="name-input"
        size="small"
        placeholder="流程名称"
        maxlength="64"
        data-testid="flow-name-input"
      />
      <el-select
        v-model="formId"
        class="form-select"
        size="small"
        placeholder="绑定表单"
        data-testid="flow-form-select"
      >
        <el-option v-for="form in forms" :key="form.id" :label="form.name" :value="form.id" />
      </el-select>
      <div class="header-actions">
        <el-button type="primary" size="small" :loading="saving" data-testid="flow-save-btn" @click="handleSave">
          保存流程
        </el-button>
        <el-button size="small" data-testid="flow-cancel-btn" @click="emit('cancel')">返回列表</el-button>
      </div>
    </header>

    <el-alert
      v-if="errorMessage"
      :title="errorMessage"
      type="error"
      show-icon
      :closable="false"
      class="designer-alert"
      data-testid="flow-designer-error"
    />

    <div class="designer-body">
      <aside class="palette" data-testid="flow-palette">
        <div class="palette-title">节点</div>
        <button
          type="button"
          class="palette-item palette-start"
          draggable="true"
          data-testid="flow-palette-start"
          @dragstart="onDragStart($event, 'start')"
          @click="addNode('start')"
        >
          开始
        </button>
        <button
          type="button"
          class="palette-item palette-approval"
          draggable="true"
          data-testid="flow-palette-approval"
          @dragstart="onDragStart($event, 'approval')"
          @click="addNode('approval')"
        >
          审批
        </button>
        <button
          type="button"
          class="palette-item palette-end"
          draggable="true"
          data-testid="flow-palette-end"
          @dragstart="onDragStart($event, 'end')"
          @click="addNode('end')"
        >
          结束
        </button>
        <div class="palette-title">连线</div>
        <button
          type="button"
          class="palette-item"
          :class="{ 'palette-active': edgeMode }"
          data-testid="flow-palette-edge"
          @click="toggleEdgeMode"
        >
          {{ edgeMode ? '连线中…' : '连线' }}
        </button>
        <el-button
          size="small"
          plain
          type="danger"
          class="palette-delete"
          data-testid="flow-delete-selected-btn"
          @click="deleteSelected"
        >
          删除选中
        </el-button>
        <p v-if="hint" class="palette-hint" data-testid="flow-designer-hint">{{ hint }}</p>
      </aside>

      <div class="canvas-wrap" data-testid="flow-canvas-wrap" @dragover.prevent @drop="onDrop">
        <div ref="canvasRef" class="canvas" data-testid="flow-canvas"></div>
      </div>

      <aside class="config-panel" data-testid="flow-config-panel">
        <template v-if="selectedNode">
          <div class="config-title">{{ DEFAULT_NODE_NAME[selectedNode.type] }}节点</div>
          <div class="field-label">节点名称</div>
          <el-input
            v-model="nodeNameDraft"
            size="small"
            maxlength="64"
            placeholder="节点名称"
            data-testid="flow-node-name-input"
            @change="applyNodeName"
          />
          <template v-if="selectedNode.type === 'approval'">
            <div class="field-label">审批人（指定成员）</div>
            <el-select
              v-model="approverDraft"
              size="small"
              multiple
              filterable
              placeholder="选择审批人"
              data-testid="flow-approver-select"
              @change="applyApprover"
            >
              <el-option v-for="user in users" :key="user.id" :label="user.name" :value="user.id" />
            </el-select>
          </template>
          <el-button
            size="small"
            plain
            type="danger"
            class="config-delete"
            data-testid="flow-delete-node-btn"
            @click="deleteSelected"
          >
            删除节点
          </el-button>
        </template>
        <template v-else-if="selectedEdge">
          <div class="config-title">连线</div>
          <p class="config-empty">已在画布中选中一条连线，可删除后重新连接。</p>
          <el-button
            size="small"
            plain
            type="danger"
            class="config-delete"
            data-testid="flow-delete-edge-btn"
            @click="deleteSelected"
          >
            删除连线
          </el-button>
        </template>
        <template v-else>
          <div class="config-title">属性配置</div>
          <p class="config-empty">点击画布中的节点或连线进行配置；点击左侧调色板添加节点，使用「连线」依次点击起点与终点节点连接。</p>
        </template>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.flow-designer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  padding: 10px 12px 12px;
  box-sizing: border-box;
  user-select: none;
}

.designer-header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.name-input {
  width: 180px;
}

.form-select {
  width: 160px;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.designer-alert {
  flex-shrink: 0;
}

.designer-body {
  display: flex;
  flex: 1;
  gap: 8px;
  min-height: 0;
}

.palette {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 96px;
  flex-shrink: 0;
  padding: 8px;
  border-radius: 10px;
  background: rgba(241, 245, 249, 0.9);
  border: 1px solid #e2e8f0;
  box-sizing: border-box;
  overflow: auto;
}

.palette-title {
  font-size: 11px;
  font-weight: 600;
  color: #64748b;
  margin-top: 4px;
}

.palette-item {
  width: 100%;
  padding: 7px 4px;
  border-radius: 8px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #0f172a;
  font-size: 12px;
  cursor: grab;
  text-align: center;
}

.palette-item:hover {
  border-color: #d97706;
}

.palette-start {
  border-color: #86efac;
  background: #f0fdf4;
}

.palette-approval {
  border-color: #fcd34d;
  background: #fffbeb;
}

.palette-end {
  border-color: #fca5a5;
  background: #fef2f2;
}

.palette-active {
  border-color: #2563eb;
  background: #eff6ff;
  color: #1d4ed8;
  font-weight: 600;
}

.palette-delete {
  margin-top: 8px;
  width: 100%;
}

.palette-hint {
  margin: 6px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: #b45309;
}

.canvas-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 260px;
  border-radius: 10px;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  overflow: hidden;
}

.canvas {
  position: absolute;
  inset: 0;
}

.config-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 190px;
  flex-shrink: 0;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(241, 245, 249, 0.9);
  border: 1px solid #e2e8f0;
  box-sizing: border-box;
  overflow: auto;
}

.config-title {
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
}

.field-label {
  margin-top: 4px;
  font-size: 11px;
  color: #64748b;
}

.config-empty {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: #64748b;
}

.config-delete {
  margin-top: 8px;
}
</style>
