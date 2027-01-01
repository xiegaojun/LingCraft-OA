<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import DeptPickerDialog from '@/components/pickers/DeptPickerDialog.vue';
import UserPickerTrigger from '@/components/pickers/UserPickerTrigger.vue';
import RolePickerDialog from '@/components/pickers/RolePickerDialog.vue';
import UserPickerDialog from '@/components/pickers/UserPickerDialog.vue';
import MenuIcon from '@/components/MenuIcon.vue';
import { uploadFormFieldFile } from '@/api/forms';
import { fetchUserBriefs, type UserBriefDetail } from '@/api/users';
import { useAuthStore } from '@/stores/auth';
import type {
  ButtonItem,
  DeptTreeNode,
  FormButtonLayoutNode,
  FormButtonStyle,
  FormCellLayoutNode,
  FormDisplayLayoutNode,
  FormField,
  FormFlex2LayoutNode,
  FormFlexLayoutNode,
  FormLayoutNode,
  RoleOption,
} from '@/types/api';
import { resolveButtonDisplay } from './form-buttons';
import { isDisplayNodeKind } from './display-config';
import { sanitizeRichTextHtml } from './wang-editor-config';
import ApprovalRecordPanel from './ApprovalRecordPanel.vue';
import RuntimeDisplayNode from './RuntimeDisplayNode.vue';
import RuntimeChartNode from './RuntimeChartNode.vue';
import RuntimeDataSelect from './RuntimeDataSelect.vue';
import RuntimeMermaidNode from './RuntimeMermaidNode.vue';
import RuntimeDataTable from './RuntimeDataTable.vue';
import RuntimeSubform from './RuntimeSubform.vue';
import RuntimeTableForm from './RuntimeTableForm.vue';
import RuntimeVxeTable from './RuntimeVxeTable.vue';
import TdtMapPicker from './TdtMapPicker.vue';
import { ROW_TABLE_FIELD_TYPES } from './form-schema';
import { cityCodeName, cityOptions } from './china-area';
import type { RuntimeFieldOptions } from './runtime-options';
import type { TdtPoint } from './tianditu';

/**
 * 表单运行时布局递归渲染：按规范化 schema 渲染字段控件（Element Plus）与布局容器（分组/分栏/标签页）。
 * 业务组件：用户选择（远程虚拟选择下拉）、部门选择（部门树选择）、
 * 弹窗选择器（userPicker/deptPicker/rolePicker：点击触发器打开弹窗选择，单选存 ID / 多选存 ID 数组，显示名称回显）、
 * 关联表单（目标表单记录下拉）、流水号（只读展示）。
 */
defineOptions({ name: 'RuntimeLayoutNode' });

interface PickOption {
  id: number;
  label: string;
}

const props = defineProps<{
  node: FormLayoutNode;
  fields: Record<string, FormField>;
  values: Record<string, unknown>;
  options: RuntimeFieldOptions;
  /** 业务组件回显名称（记录响应中的 <列名>Name / <列名>Title，缺失为 null） */
  displays: Record<string, string | null>;
  /** 全局按钮目录按 id 索引（按钮业务组件按定义解析名称/图标/类型/脚本） */
  buttons?: Record<number, ButtonItem>;
  /** 按钮有效权限码所属窗口菜单 id */
  buttonMenuId?: number;
  /** 按钮节点点击回调（表单运行时执行标准/自定义动作与点击事件脚本） */
  buttonClickHandler?: (node: FormButtonLayoutNode) => void;
  /** 字段值变更/点击回调（表单运行时触发组件事件脚本） */
  fieldChangeHandler?: (name: string, value: unknown) => void;
  fieldClickHandler?: (name: string) => void;
  /** 审批记录组件上下文：当前表单/记录/流程实例（只读展示流程进度与审批历史） */
  formId?: number | null;
  recordId?: number | null;
  flowInstanceId?: number | null;
  /** 字段联动：是否按 control.show 可见 / 按 control.disable 或只读/计算字段禁用 */
  fieldVisible?: (name: string) => boolean;
  fieldDisabled?: (name: string) => boolean;
  /** 用户脚本执行器（辅助按钮点击事件复用表单运行时执行器） */
  scriptRunner?: (script: string, label: string) => Promise<boolean> | void;
  /** 分步表单：校验当前步骤字段（由表单运行时调用 el-form 校验） */
  validateHandler?: () => Promise<boolean>;
  /** 分步表单：最后一步「提交」（由表单运行时执行保存/提交） */
  stepSubmitHandler?: () => Promise<void> | void;
}>();

const auth = useAuthStore();

/** 递归子节点透传属性（避免在模板多处重复列出） */
const childProps = computed(() => ({
  fields: props.fields,
  values: props.values,
  options: props.options,
  displays: props.displays,
  buttons: props.buttons,
  buttonMenuId: props.buttonMenuId,
  buttonClickHandler: props.buttonClickHandler,
  fieldChangeHandler: props.fieldChangeHandler,
  fieldClickHandler: props.fieldClickHandler,
  formId: props.formId,
  recordId: props.recordId,
  flowInstanceId: props.flowInstanceId,
  fieldVisible: props.fieldVisible,
  fieldDisabled: props.fieldDisabled,
  scriptRunner: props.scriptRunner,
  validateHandler: props.validateHandler,
  stepSubmitHandler: props.stepSubmitHandler,
}));

function fieldIsVisible(name: string): boolean {
  return props.fieldVisible ? props.fieldVisible(name) : true;
}

/** 模板回调（箭头函数）中取当前字段节点列名：保持 TypeScript 对联合节点类型的收窄可用 */
function nodeFieldName(node: FormLayoutNode): string {
  return node.type === 'field' ? node.name : '';
}

/** 展示/辅助类布局节点（统计数值/链接/Markdown/二维码等）统一交由 RuntimeDisplayNode 渲染 */
function displayNode(node: FormLayoutNode): FormDisplayLayoutNode | null {
  return isDisplayNodeKind(node.type) ? (node as FormDisplayLayoutNode) : null;
}

const FLEX_JUSTIFY_CSS: Record<string, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  between: 'space-between',
  around: 'space-around',
  evenly: 'space-evenly',
};
const FLEX_ALIGN_CSS: Record<string, string> = {
  start: 'flex-start',
  center: 'center',
  end: 'flex-end',
  stretch: 'stretch',
};

function flexStyle(node: FormFlexLayoutNode): Record<string, string> {
  return {
    display: 'flex',
    flexDirection: node.direction,
    justifyContent: FLEX_JUSTIFY_CSS[node.justify] ?? 'flex-start',
    alignItems: FLEX_ALIGN_CSS[node.align] ?? 'stretch',
    flexWrap: node.wrap ? 'wrap' : 'nowrap',
    gap: `${node.gap}px`,
  };
}

function flex2ItemStyle(node: FormFlex2LayoutNode): Record<string, string> {
  const width = `calc(${100 / node.cols}% - ${(node.gap * (node.cols - 1)) / node.cols}px)`;
  return { flex: '0 0 auto', width, maxWidth: '100%', boxSizing: 'border-box' };
}

function cellStyle(node: FormCellLayoutNode): Record<string, string> {
  const width = `${(node.span / 24) * 100}%`;
  return { flex: `0 0 ${width}`, width, maxWidth: '100%', boxSizing: 'border-box' };
}

function fieldIsDisabled(name: string): boolean {
  return props.fieldDisabled ? props.fieldDisabled(name) : false;
}

/** 自定义 props 透传：过滤保留属性（避免覆盖运行时绑定） */
const RESERVED_PROP_KEYS = new Set([
  'modelValue',
  'model-value',
  'value',
  'disabled',
  'key',
  'ref',
  'class',
  'style',
  'id',
  'data-testid',
  'on',
  'native',
]);
function customProps(field: FormField | undefined): Record<string, unknown> {
  if (!field?.props) return {};
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(field.props)) {
    if (!RESERVED_PROP_KEYS.has(key)) result[key] = value;
  }
  return result;
}

function numberProp(field: FormField, key: string, fallback: number): number {
  const value = field.props?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function cascadeOptions(field: FormField): Array<{ label: string; value: string }> {
  return field.options.map((option) => ({ label: option.label, value: option.value }));
}

function transferData(field: FormField): Array<{ key: string; label: string }> {
  return field.options.map((option) => ({ key: option.value, label: option.label }));
}

function treeData(field: FormField): Array<{ label: string; value: string }> {
  return field.options.map((option) => ({ label: option.label, value: option.value }));
}

function treeChecked(name: string): string[] {
  const value = props.values[name];
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

function handleTreeCheck(name: string, info: { checkedKeys: Array<string | number> }): void {
  const next = info.checkedKeys.map((key) => String(key));
  setFieldValue(name, next);
  props.fieldChangeHandler?.(name, next);
}

function uploadedFiles(name: string): Array<{ id: number; name: string; url: string }> {
  const value = props.values[name];
  return Array.isArray(value) ? (value as Array<{ id: number; name: string; url: string }>) : [];
}

interface UploadRequestOptions {
  file: File;
  onSuccess?: (response: unknown) => void;
  onError?: (error: Error) => void;
}

/** 上传组件：文件进入文件域「业务文件」日期归档目录（source=business），记录中保存 { id, name, url } 列表 */
async function handleUploadRequest(name: string, options: UploadRequestOptions): Promise<void> {
  try {
    const uploaded = await uploadFormFieldFile(options.file);
    const current = [...uploadedFiles(name)];
    for (const item of uploaded) {
      if (!current.some((existing) => existing.id === item.id)) {
        current.push(item);
      }
    }
    setFieldValue(name, current);
    props.fieldChangeHandler?.(name, current);
    options.onSuccess?.(uploaded);
  } catch (error) {
    options.onError?.(error instanceof Error ? error : new Error('上传失败'));
  }
}

function removeUploadedFile(name: string, fileId: number): void {
  const next = uploadedFiles(name).filter((item) => item.id !== fileId);
  setFieldValue(name, next);
  props.fieldChangeHandler?.(name, next);
}

// ---------- 富文本（contenteditable 简易编辑）：非受控 DOM，外部值变化时仅同步非聚焦编辑器 ----------
// 渲染回显统一经 safeHtml（DOMPurify）清洗（去除 script/iframe/事件属性/javascript: 协议），避免历史或接口写入的 HTML 执行脚本
const richTextEls = new Map<string, HTMLElement>();

function renderRichText(el: HTMLElement, value: unknown): void {
  const next = typeof value === 'string' ? safeHtml(value) : '';
  if (el.innerHTML !== next) {
    el.innerHTML = next;
  }
}

function bindRichText(name: string, el: unknown): void {
  if (!(el instanceof HTMLElement)) return;
  richTextEls.set(name, el);
  if (el.dataset.lcRichBound !== '1') {
    el.dataset.lcRichBound = '1';
    renderRichText(el, props.values[name]);
  }
}

function handleRichTextInput(name: string, event: Event): void {
  const target = event.target as HTMLElement | null;
  if (target) {
    setFieldValue(name, target.innerHTML);
  }
}

function handleRichTextBlur(name: string): void {
  props.fieldChangeHandler?.(name, props.values[name]);
}

// ---------- 手写签名（canvas 绘制，值为 PNG data URL） ----------
interface SignatureDrawing {
  name: string;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  lastX: number;
  lastY: number;
}

const signatureCanvases = new Map<string, HTMLCanvasElement>();
let signatureDrawing: SignatureDrawing | null = null;

function bindSignatureCanvas(name: string, el: unknown): void {
  if (!(el instanceof HTMLCanvasElement)) return;
  signatureCanvases.set(name, el);
  const ctx = el.getContext('2d');
  if (ctx) {
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.strokeStyle = getComputedStyle(el).color || 'currentColor';
  }
}

function signaturePoint(event: MouseEvent, canvas: HTMLCanvasElement): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  return {
    x: rect.width > 0 ? ((event.clientX - rect.left) * canvas.width) / rect.width : 0,
    y: rect.height > 0 ? ((event.clientY - rect.top) * canvas.height) / rect.height : 0,
  };
}

function startSignature(name: string, event: MouseEvent): void {
  if (fieldIsDisabled(name)) return;
  const canvas = signatureCanvases.get(name);
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;
  const point = signaturePoint(event, canvas);
  signatureDrawing = { name, canvas, ctx, lastX: point.x, lastY: point.y };
}

function moveSignature(name: string, event: MouseEvent): void {
  if (!signatureDrawing || signatureDrawing.name !== name) return;
  const point = signaturePoint(event, signatureDrawing.canvas);
  signatureDrawing.ctx.beginPath();
  signatureDrawing.ctx.moveTo(signatureDrawing.lastX, signatureDrawing.lastY);
  signatureDrawing.ctx.lineTo(point.x, point.y);
  signatureDrawing.ctx.stroke();
  signatureDrawing.lastX = point.x;
  signatureDrawing.lastY = point.y;
}

function endSignature(name: string): void {
  if (!signatureDrawing || signatureDrawing.name !== name) return;
  const { canvas } = signatureDrawing;
  signatureDrawing = null;
  const url = canvas.toDataURL('image/png');
  setFieldValue(name, url);
  props.fieldChangeHandler?.(name, url);
}

function clearSignature(name: string): void {
  const canvas = signatureCanvases.get(name);
  if (canvas) {
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
  }
  setFieldValue(name, undefined);
  props.fieldChangeHandler?.(name, undefined);
}

watch(
  () => props.values,
  () => {
    for (const [name, el] of richTextEls) {
      if (document.activeElement === el) continue;
      renderRichText(el, props.values[name]);
    }
  },
  { deep: true },
);

/**
 * 富文本/HTML 节点安全清洗：复用富文本 DOMPurify 白名单（覆盖 wangEditor 输出，移除 script/iframe、事件属性、javascript: 协议等），防 XSS。
 * 即使历史记录或接口写入的 HTML 含 `<svg/onload=...>` 等绕过正则的 payload 也会被清洗。
 */
function safeHtml(content: string): string {
  return sanitizeRichTextHtml(content);
}

function runAuxButtonClick(item: { label: string; events?: Record<string, string> }): void {
  const script = item.events?.click;
  if (script && script.trim()) {
    void props.scriptRunner?.(script, `按钮「${item.label}」点击事件`);
  }
}

function tableRows(node: FormLayoutNode): Array<Array<FormLayoutNode | null>> {
  if (node.type !== 'table') return [];
  const rows: Array<Array<FormLayoutNode | null>> = [];
  const cols = Math.max(1, node.cols);
  for (let index = 0; index < node.cells.length; index += cols) {
    const row: Array<FormLayoutNode | null> = [];
    for (let offset = 0; offset < cols; offset += 1) {
      row.push(node.cells[index + offset] ?? null);
    }
    rows.push(row);
  }
  return rows;
}

function buttonDisplay(node: FormButtonLayoutNode) {
  return resolveButtonDisplay(node, props.buttons ?? {}, props.buttonMenuId ?? 0, (code) => auth.hasButton(code));
}

function elButtonType(style: FormButtonStyle): 'primary' | 'success' | 'warning' | 'danger' | 'info' | undefined {
  return style === 'default' ? undefined : style;
}

function placeholderOf(field: FormField, fallback: string): string {
  return field.placeholder || fallback;
}

function currentId(fieldName: string): number | null {
  const value = props.values[fieldName];
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

/** 已选值不在候选项中（如用户被停用/记录被删除）时追加回显项：优先显示服务端解析的名称，否则显示兜底文本 */
function withFallback(base: PickOption[], fieldName: string, fallbackPrefix: string): PickOption[] {
  const value = currentId(fieldName);
  if (value === null || base.some((option) => option.id === value)) {
    return base;
  }
  const display = props.displays[fieldName];
  return [...base, { id: value, label: display ? display : `${fallbackPrefix} #${value}` }];
}

function userSelectModel(fieldName: string): number | number[] | null {
  const value = props.values[fieldName];
  if (props.fields[fieldName]?.multiple === true) {
    return Array.isArray(value) ? value.map(Number).filter((id) => Number.isInteger(id) && id > 0) : [];
  }
  return currentId(fieldName);
}

function handleUserSelectChange(fieldName: string, value: number | number[] | null): void {
  if (props.fields[fieldName]?.multiple === true) {
    const next = Array.isArray(value) ? value : [];
    setFieldValue(fieldName, next);
    props.fieldChangeHandler?.(fieldName, next);
    return;
  }
  const next = typeof value === 'number' && value > 0 ? value : undefined;
  setFieldValue(fieldName, next);
  props.fieldChangeHandler?.(fieldName, next);
}

function relationOptions(fieldName: string): PickOption[] {
  return withFallback(
    (props.options.relations[fieldName] ?? []).map((record) => ({ id: record.id, label: record.title })),
    fieldName,
    '记录不存在或已删除',
  );
}

function containsDept(nodes: DeptTreeNode[], id: number): boolean {
  for (const node of nodes) {
    if (node.id === id || containsDept(node.children ?? [], id)) {
      return true;
    }
  }
  return false;
}

function deptTree(fieldName: string): DeptTreeNode[] {
  const value = currentId(fieldName);
  if (value === null || containsDept(props.options.depts, value)) {
    return props.options.depts;
  }
  const display = props.displays[fieldName];
  const fallback: DeptTreeNode = {
    id: value,
    name: display ? display : `部门 #${value}`,
    parentId: null,
    sort: 0,
    leaderId: null,
    leaderName: null,
    leaderIds: [],
    leaderNames: [],
    userCount: 0,
    dataPermission: false,
    children: [],
  };
  return [...props.options.depts, fallback];
}

function serialText(fieldName: string): string {
  const value = props.values[fieldName];
  return typeof value === 'string' ? value : '';
}

function autoIdText(fieldName: string): string {
  const value = props.values[fieldName];
  return typeof value === 'string' ? value : '';
}

/** elMention：@ 触发字符（默认 @）与候选项（来自字段选项） */
function mentionPrefix(field: FormField): string {
  const prefix = field.props?.prefix;
  return typeof prefix === 'string' && prefix.length === 1 ? prefix : '@';
}

function mentionOptions(field: FormField): Array<{ label: string; value: string }> {
  return field.options.map((option) => ({ label: option.label, value: option.value }));
}

function tdtPoint(fieldName: string): TdtPoint | null {
  const value = props.values[fieldName];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.lng !== 'number' || typeof record.lat !== 'number') {
    return null;
  }
  const point: TdtPoint = { lng: record.lng, lat: record.lat };
  if (typeof record.address === 'string' && record.address !== '') {
    point.address = record.address;
  }
  return point;
}

function updateTdtPoint(name: string, value: TdtPoint | null): void {
  setFieldValue(name, value);
  props.fieldChangeHandler?.(name, value);
}

function dataSelectValue(name: string): string | string[] | undefined {
  const value = props.values[name];
  if (Array.isArray(value)) return value.map((item) => String(item));
  return typeof value === 'string' ? value : undefined;
}

function updateDataSelect(name: string, value: string | string[] | null): void {
  const field = props.fields[name];
  if (value === null) {
    setFieldValue(name, field?.multiple ? [] : undefined);
  } else {
    setFieldValue(name, value);
  }
  props.fieldChangeHandler?.(name, value);
}

function tableSelected(name: string): Array<string | number> {
  const value = props.values[name];
  return Array.isArray(value) ? (value as Array<string | number>) : [];
}

function updateTableSelection(name: string, value: Array<string | number>): void {
  setFieldValue(name, value);
  props.fieldChangeHandler?.(name, value);
}

function rowTableRows(name: string): Array<Record<string, unknown>> {
  const value = props.values[name];
  return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
}

function updateRowTable(name: string, rows: Array<Record<string, unknown>>): void {
  setFieldValue(name, rows);
  props.fieldChangeHandler?.(name, rows);
}

// ---------- 分步表单（steps）/ 弹层（dialog / drawer） ----------

const stepIndex = ref(0);
const stepValidating = ref(false);

async function goNextStep(node: FormLayoutNode): Promise<void> {
  if (node.type !== 'steps' || stepValidating.value) return;
  if (stepIndex.value >= node.steps.length - 1) return;
  stepValidating.value = true;
  try {
    const valid = props.validateHandler ? await props.validateHandler() : true;
    if (valid && stepIndex.value < node.steps.length - 1) {
      stepIndex.value += 1;
    }
  } finally {
    stepValidating.value = false;
  }
}

function goPrevStep(): void {
  if (stepIndex.value > 0) {
    stepIndex.value -= 1;
  }
}

function submitSteps(): void {
  void props.stepSubmitHandler?.();
}

const dialogVisible = ref(false);
const drawerVisible = ref(false);

function activeStepChildren(node: FormLayoutNode): FormLayoutNode[] {
  if (node.type !== 'steps') return [];
  return node.steps[stepIndex.value]?.children ?? [];
}

/** 展示值节点（fcValue）：只读展示目标字段当前值（选项显示文本、省市区显示名称、数组以「、」连接） */
function formatValueNode(node: FormLayoutNode): string {
  if (node.type !== 'value' || !node.target) {
    return '-';
  }
  const field = props.fields[node.target];
  const value = props.values[node.target];
  if (value === undefined || value === null || value === '') {
    return '-';
  }
  const optionLabel = (raw: unknown): string => {
    if (!field || field.options.length === 0) return String(raw);
    const matched = field.options.find((option) => option.value === String(raw));
    return matched ? matched.label : String(raw);
  };
  if (field?.type === 'city' && Array.isArray(value)) {
    return value.length > 0 ? value.map((code) => cityCodeName(String(code))).join(' / ') : '-';
  }
  if (field?.type === 'tdtMap' && typeof value === 'object' && !Array.isArray(value)) {
    const point = value as Record<string, unknown>;
    return typeof point.lng === 'number' && typeof point.lat === 'number' ? `${point.lng}, ${point.lat}` : '-';
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '-';
    if (value.every((item) => typeof item === 'string' || typeof item === 'number')) {
      return value.map((item) => optionLabel(item)).join('、');
    }
    return `${value.length} 行`;
  }
  if (typeof value === 'boolean') {
    return value ? '是' : '否';
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return optionLabel(value);
}

// ---------- 弹窗选择器（userPicker / deptPicker / rolePicker） ----------

const pickerVisible = ref(false);
const activePickerField = ref<FormField | null>(null);

function openPicker(field: FormField): void {
  activePickerField.value = field;
  pickerVisible.value = true;
}

function pickerMultiple(field: FormField): boolean {
  return field.type === 'rolePicker' || field.multiple === true;
}

function pickerSelectedIds(): number[] {
  const field = activePickerField.value;
  if (!field) {
    return [];
  }
  const value = props.values[field.name];
  if (pickerMultiple(field)) {
    return Array.isArray(value) ? value.map((item) => Number(item)).filter((id) => Number.isInteger(id) && id > 0) : [];
  }
  return typeof value === 'number' && value > 0 ? [value] : [];
}

function findDeptNameById(nodes: DeptTreeNode[], id: number): string | null {
  for (const node of nodes) {
    if (node.id === id) {
      return node.name;
    }
    const found = findDeptNameById(node.children ?? [], id);
    if (found) {
      return found;
    }
  }
  return null;
}

function nonUserPickerOptionName(field: FormField, id: number): string {
  if (field.type === 'deptPicker') {
    return findDeptNameById(props.options.depts, id) ?? `部门 #${id}`;
  }
  return props.options.roles.find((role) => role.id === id)?.name ?? `角色 #${id}`;
}

interface UserCarrySource {
  name: string;
  username: string;
  phone?: string | null;
  email?: string | null;
  deptName: string | null;
  roleNames?: string[];
  status: string;
}

/** 写入当前表单值（values 为运行时表单的响应式对象） */
function setFieldValue(name: string, value: unknown): void {
  const target = props.values as Record<string, unknown>;
  target[name] = value;
}

/** 子表单行数组（运行时会 resetValues/fillFromRecord 初始化为响应式数组；兜底返回空数组） */
function subformRows(name: string): Array<Record<string, unknown>> {
  const value = props.values[name];
  return Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
}

/** 写入业务组件回显名称（displays 为运行时表单的响应式对象） */
function setFieldDisplay(name: string, value: string | null): void {
  const target = props.displays as Record<string, string | null>;
  target[name] = value;
}

/** 带出字段：弹窗选择器选中后把源字段数据写入目标字段（多选写为英文逗号分隔字符串；目标字段响应式更新） */
function findByDept(nodes: DeptTreeNode[], id: number): DeptTreeNode | null {
  for (const node of nodes) {
    if (node.id === id) {
      return node;
    }
    const found = findByDept(node.children ?? [], id);
    if (found) {
      return found;
    }
  }
  return null;
}

function userCarryValue(user: UserCarrySource, source: string): string {
  switch (source) {
    case 'name':
      return user.name ?? '';
    case 'username':
      return user.username ?? '';
    case 'phone':
      return user.phone ?? '';
    case 'email':
      return user.email ?? '';
    case 'dept':
      return user.deptName ?? '';
    case 'roles':
      return (user.roleNames ?? []).join(',');
    case 'status':
      return user.status === 'enabled' ? '启用' : user.status === 'disabled' ? '停用' : (user.status ?? '');
    default:
      return '';
  }
}

function deptCarryValue(node: DeptTreeNode, source: string): string {
  switch (source) {
    case 'name':
      return node.name ?? '';
    case 'parent': {
      const parent =
        node.parentId === null || node.parentId === undefined ? null : findByDept(props.options.depts, node.parentId);
      return parent ? parent.name : '';
    }
    case 'leader':
      return (node.leaderNames ?? []).join(',');
    case 'sort':
      return String(node.sort ?? '');
    default:
      return '';
  }
}

function roleCarryValue(role: RoleOption, source: string): string {
  if (source === 'name') {
    return role.name ?? '';
  }
  if (source === 'remark') {
    return role.remark ?? '';
  }
  return '';
}

function carryValueOf(field: FormField, id: number, source: string, briefById: Map<number, UserBriefDetail>): string {
  if (field.type === 'userPicker') {
    const user = briefById.get(id);
    return user ? userCarryValue(user, source) : '';
  }
  if (field.type === 'deptPicker') {
    const node = findByDept(props.options.depts, id);
    return node ? deptCarryValue(node, source) : '';
  }
  const role = props.options.roles.find((item) => item.id === id);
  return role ? roleCarryValue(role, source) : '';
}

/** 按目标字段类型写入带出值（字符串/逗号分隔选项/数字/布尔） */
function coerceCarryValue(field: FormField, text: string): unknown {
  if (field.type === 'checkbox' || field.type === 'multiSelect') {
    return text === '' ? [] : text.split(',').filter((item) => item !== '');
  }
  if (field.type === 'number') {
    return text === '' ? undefined : Number(text);
  }
  if (field.type === 'switch') {
    return text === 'true' || text === '1';
  }
  return text;
}

function applyCarryOver(field: FormField, ids: number[], briefById: Map<number, UserBriefDetail>): void {
  const mappings = field.carryOver;
  if (!mappings || mappings.length === 0) {
    return;
  }
  for (const mapping of mappings) {
    const targetField = props.fields[mapping.target];
    if (!targetField) {
      continue;
    }
    const text = ids
      .map((id) => carryValueOf(field, id, mapping.source, briefById))
      .filter((value) => value !== '')
      .join(',');
    setFieldValue(mapping.target, coerceCarryValue(targetField, text));
  }
}

async function handlePickerConfirm(ids: number[]): Promise<void> {
  const field = activePickerField.value;
  if (!field) {
    return;
  }
  const isUser = field.type === 'userPicker';
  let briefById = new Map<number, UserBriefDetail>();
  if (isUser && ids.length > 0) {
    try {
      const briefs = await fetchUserBriefs(ids);
      briefById = new Map(briefs.map((item) => [item.id, item]));
    } catch {
      briefById = new Map();
    }
  }
  const nameOf = (id: number): string =>
    isUser ? (briefById.get(id)?.name ?? `用户 #${id}`) : nonUserPickerOptionName(field, id);
  if (pickerMultiple(field)) {
    setFieldValue(field.name, [...ids]);
    setFieldDisplay(field.name, ids.length > 0 ? ids.map(nameOf).join('、') : null);
    applyCarryOver(field, ids, briefById);
    props.fieldChangeHandler?.(field.name, [...ids]);
  } else {
    const id = ids[0];
    if (typeof id === 'number' && id > 0) {
      setFieldValue(field.name, id);
      setFieldDisplay(field.name, nameOf(id));
      applyCarryOver(field, [id], briefById);
      props.fieldChangeHandler?.(field.name, id);
    } else {
      setFieldValue(field.name, undefined);
      setFieldDisplay(field.name, null);
      applyCarryOver(field, [], briefById);
      props.fieldChangeHandler?.(field.name, undefined);
    }
  }
}

function pickerText(field: FormField): string {
  const display = props.displays[field.name];
  return typeof display === 'string' && display !== '' ? display : '';
}

const rolePickerOptions = computed(() =>
  props.options.roles.map((role) => ({ id: role.id, name: role.name, remark: role.remark ?? undefined })),
);
</script>

<template>
  <template v-if="node.type === 'field'">
    <el-form-item
      v-if="fields[node.name] && fields[node.name].type !== 'hidden' && fieldIsVisible(node.name)"
      :label="fields[node.name].label"
      :prop="node.name"
      :id="fields[node.name].style?.id || undefined"
      :class="[{ 'is-linkage-disabled': fieldIsDisabled(node.name) }, fields[node.name].style?.className]"
      :style="fields[node.name].style?.style || undefined"
      :data-testid="`runtime-item-${node.name}`"
      @click="fieldClickHandler?.(node.name)"
    >
      <el-input
        v-if="fields[node.name].type === 'input'"
        v-model="values[node.name] as string"
        v-bind="customProps(fields[node.name])"
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        clearable
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-input
        v-else-if="fields[node.name].type === 'textarea'"
        v-model="values[node.name] as string"
        v-bind="customProps(fields[node.name])"
        type="textarea"
        :rows="3"
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-mention
        v-else-if="fields[node.name].type === 'mention'"
        v-model="values[node.name] as string"
        :options="mentionOptions(fields[node.name])"
        :prefix="mentionPrefix(fields[node.name])"
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}，输入 @ 可提及其他人员`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-input-number
        v-else-if="fields[node.name].type === 'number'"
        v-model="values[node.name] as number | undefined"
        controls-position="right"
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-date-picker
        v-else-if="fields[node.name].type === 'date'"
        v-model="values[node.name] as string | null"
        type="date"
        value-format="YYYY-MM-DD"
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-date-picker
        v-else-if="fields[node.name].type === 'datetime'"
        v-model="values[node.name] as string | null"
        type="datetime"
        format="YYYY-MM-DD HH:mm:ss"
        value-format="YYYY-MM-DD HH:mm:ss"
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-radio-group
        v-else-if="fields[node.name].type === 'radio'"
        v-model="values[node.name] as string"
        :disabled="fieldIsDisabled(node.name)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-radio v-for="option in fields[node.name].options" :key="option.value" :value="option.value">
          {{ option.label }}
        </el-radio>
      </el-radio-group>
      <el-checkbox-group
        v-else-if="fields[node.name].type === 'checkbox'"
        v-model="values[node.name] as string[]"
        :disabled="fieldIsDisabled(node.name)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-checkbox v-for="option in fields[node.name].options" :key="option.value" :value="option.value">
          {{ option.label }}
        </el-checkbox>
      </el-checkbox-group>
      <el-select
        v-else-if="fields[node.name].type === 'select'"
        v-model="values[node.name] as string"
        clearable
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-option
          v-for="option in fields[node.name].options"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-select
        v-else-if="fields[node.name].type === 'multiSelect'"
        v-model="values[node.name] as string[]"
        multiple
        clearable
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-option
          v-for="option in fields[node.name].options"
          :key="option.value"
          :label="option.label"
          :value="option.value"
        />
      </el-select>
      <el-segmented
        v-else-if="fields[node.name].type === 'segmented'"
        v-model="values[node.name] as string"
        :options="fields[node.name].options"
        :disabled="fieldIsDisabled(node.name)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-switch
        v-else-if="fields[node.name].type === 'switch'"
        v-model="values[node.name] as boolean"
        :disabled="fieldIsDisabled(node.name)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <UserPickerTrigger
        v-else-if="fields[node.name].type === 'userSelect'"
        :model-value="userSelectModel(node.name)"
        :multiple="fields[node.name].multiple === true"
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :dialog-title="`选择${fields[node.name].label}`"
        :testid="`runtime-field-${node.name}`"
        @change="handleUserSelectChange(node.name, $event)"
      />
      <el-tree-select
        v-else-if="fields[node.name].type === 'deptSelect'"
        v-model="values[node.name] as number | undefined"
        :data="deptTree(node.name)"
        node-key="id"
        :props="{ label: 'name', children: 'children' }"
        check-strictly
        default-expand-all
        :render-after-expand="false"
        filterable
        clearable
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-select
        v-else-if="fields[node.name].type === 'relation'"
        v-model="values[node.name] as number | undefined"
        filterable
        clearable
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      >
        <el-option
          v-for="option in relationOptions(node.name)"
          :key="option.id"
          :label="option.label"
          :value="option.id"
        />
      </el-select>
      <div
        v-else-if="
          fields[node.name].type === 'userPicker' ||
          fields[node.name].type === 'deptPicker' ||
          fields[node.name].type === 'rolePicker'
        "
        class="runtime-picker-trigger"
        :class="{ 'is-empty': !pickerText(fields[node.name]), 'is-disabled': fieldIsDisabled(node.name) }"
        :data-testid="`runtime-field-${node.name}`"
        @click="fieldIsDisabled(node.name) ? undefined : openPicker(fields[node.name])"
      >
        <span class="runtime-picker-text">{{
          pickerText(fields[node.name]) || placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)
        }}</span>
      </div>
      <RuntimeTableForm
        v-else-if="ROW_TABLE_FIELD_TYPES.includes(fields[node.name].type)"
        :field="fields[node.name]"
        :rows="rowTableRows(node.name)"
        :disabled="fieldIsDisabled(node.name)"
        :testid="`runtime-tableform-${node.name}`"
        @update:rows="(rows: Array<Record<string, unknown>>) => updateRowTable(nodeFieldName(node), rows)"
      />
      <RuntimeSubform
        v-else-if="fields[node.name].type === 'subform'"
        :field="fields[node.name]"
        :rows="subformRows(node.name)"
        @update:rows="setFieldValue(node.name, $event)"
      />
      <el-input
        v-else-if="fields[node.name].type === 'serial'"
        :model-value="serialText(node.name)"
        disabled
        :placeholder="placeholderOf(fields[node.name], '保存后自动生成')"
        :data-testid="`runtime-field-${node.name}`"
      />
      <el-input
        v-else-if="fields[node.name].type === 'autoId'"
        :model-value="autoIdText(node.name)"
        readonly
        disabled
        :placeholder="placeholderOf(fields[node.name], '新增时自动生成编号')"
        :data-testid="`runtime-field-${node.name}`"
      />
      <RuntimeDataSelect
        v-else-if="fields[node.name].type === 'dataSelect'"
        :field="fields[node.name]"
        :model-value="dataSelectValue(node.name)"
        :disabled="fieldIsDisabled(node.name)"
        :testid="`runtime-field-${node.name}`"
        @update:model-value="(value: string | string[] | null) => updateDataSelect(nodeFieldName(node), value)"
      />
      <div
        v-else-if="fields[node.name].type === 'dataTable'"
        class="runtime-control-wrap"
        :data-testid="`runtime-field-${node.name}`"
      >
        <RuntimeDataTable
          :field="fields[node.name]"
          :model-value="tableSelected(node.name)"
          :disabled="fieldIsDisabled(node.name)"
          :testid="`runtime-table-${node.name}`"
          @update:model-value="(value: Array<string | number>) => updateTableSelection(nodeFieldName(node), value)"
        />
      </div>
      <div
        v-else-if="fields[node.name].type === 'vxeTable'"
        class="runtime-control-wrap"
        :data-testid="`runtime-field-${node.name}`"
      >
        <RuntimeVxeTable
          :field="fields[node.name]"
          :model-value="tableSelected(node.name)"
          :disabled="fieldIsDisabled(node.name)"
          :testid="`runtime-vxetable-${node.name}`"
          @update:model-value="(value: Array<string | number>) => updateTableSelection(nodeFieldName(node), value)"
        />
      </div>
      <div
        v-else-if="fields[node.name].type === 'city'"
        class="runtime-control-wrap"
        :data-testid="`runtime-field-${node.name}`"
      >
        <el-cascader
          v-model="values[node.name] as string[] | undefined"
          :options="cityOptions()"
          clearable
          filterable
          :disabled="fieldIsDisabled(node.name)"
          :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
          @change="fieldChangeHandler?.(node.name, $event)"
        />
      </div>
      <TdtMapPicker
        v-else-if="fields[node.name].type === 'tdtMap'"
        :model-value="tdtPoint(node.name)"
        :disabled="fieldIsDisabled(node.name)"
        :testid="`runtime-field-${node.name}`"
        @update:model-value="(value: TdtPoint | null) => updateTdtPoint(nodeFieldName(node), value)"
      />
      <el-input
        v-else-if="fields[node.name].type === 'password'"
        v-model="values[node.name] as string"
        v-bind="customProps(fields[node.name])"
        type="password"
        show-password
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-rate
        v-else-if="fields[node.name].type === 'rate'"
        v-model="values[node.name] as number"
        v-bind="customProps(fields[node.name])"
        :max="numberProp(fields[node.name], 'max', 5)"
        :disabled="fieldIsDisabled(node.name)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-slider
        v-else-if="fields[node.name].type === 'slider'"
        v-model="values[node.name] as number"
        v-bind="customProps(fields[node.name])"
        :min="numberProp(fields[node.name], 'min', 0)"
        :max="numberProp(fields[node.name], 'max', 100)"
        :disabled="fieldIsDisabled(node.name)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-color-picker
        v-else-if="fields[node.name].type === 'colorPicker'"
        v-model="values[node.name] as string"
        v-bind="customProps(fields[node.name])"
        :disabled="fieldIsDisabled(node.name)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-time-picker
        v-else-if="fields[node.name].type === 'time'"
        v-model="values[node.name] as string | null"
        v-bind="customProps(fields[node.name])"
        format="HH:mm:ss"
        value-format="HH:mm:ss"
        :disabled="fieldIsDisabled(node.name)"
        :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-time-picker
        v-else-if="fields[node.name].type === 'timeRange'"
        v-model="values[node.name] as string[] | undefined"
        v-bind="customProps(fields[node.name])"
        is-range
        format="HH:mm:ss"
        value-format="HH:mm:ss"
        :disabled="fieldIsDisabled(node.name)"
        :start-placeholder="placeholderOf(fields[node.name], '开始时间')"
        end-placeholder="结束时间"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <el-date-picker
        v-else-if="fields[node.name].type === 'dateRange'"
        v-model="values[node.name] as string[] | undefined"
        v-bind="customProps(fields[node.name])"
        type="daterange"
        value-format="YYYY-MM-DD"
        :disabled="fieldIsDisabled(node.name)"
        :start-placeholder="placeholderOf(fields[node.name], '开始日期')"
        end-placeholder="结束日期"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <div
        v-else-if="fields[node.name].type === 'cascader'"
        class="runtime-control-wrap"
        :data-testid="`runtime-field-${node.name}`"
      >
        <el-cascader
          v-model="values[node.name] as string[] | undefined"
          v-bind="customProps(fields[node.name])"
          :options="cascadeOptions(fields[node.name])"
          clearable
          :disabled="fieldIsDisabled(node.name)"
          :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
          @change="fieldChangeHandler?.(node.name, $event)"
        />
      </div>
      <div
        v-else-if="fields[node.name].type === 'treeSelect'"
        class="runtime-control-wrap"
        :data-testid="`runtime-field-${node.name}`"
      >
        <el-tree-select
          v-model="values[node.name] as string | undefined"
          v-bind="customProps(fields[node.name])"
          :data="treeData(fields[node.name])"
          node-key="value"
          :props="{ label: 'label', children: 'children' }"
          check-strictly
          default-expand-all
          :render-after-expand="false"
          filterable
          clearable
          :disabled="fieldIsDisabled(node.name)"
          :placeholder="placeholderOf(fields[node.name], `请选择${fields[node.name].label}`)"
          @change="fieldChangeHandler?.(node.name, $event)"
        />
      </div>
      <el-transfer
        v-else-if="fields[node.name].type === 'transfer'"
        v-model="values[node.name] as string[]"
        v-bind="customProps(fields[node.name])"
        :data="transferData(fields[node.name])"
        :props="{ key: 'key', label: 'label' }"
        :disabled="fieldIsDisabled(node.name)"
        :data-testid="`runtime-field-${node.name}`"
        @change="fieldChangeHandler?.(node.name, $event)"
      />
      <div
        v-else-if="fields[node.name].type === 'tree'"
        class="runtime-tree"
        :data-testid="`runtime-field-${node.name}`"
      >
        <el-tree
          :key="`${node.name}-${JSON.stringify(treeChecked(node.name))}`"
          :data="treeData(fields[node.name])"
          :props="{ label: 'label', children: 'children' }"
          node-key="value"
          show-checkbox
          default-expand-all
          :default-checked-keys="treeChecked(node.name)"
          :data-testid="`runtime-tree-${node.name}`"
          @check="
            (_data: unknown, info: { checkedKeys: Array<string | number> }) =>
              handleTreeCheck(nodeFieldName(node), info)
          "
        />
      </div>
      <div
        v-else-if="fields[node.name].type === 'upload'"
        class="runtime-upload"
        :data-testid="`runtime-field-${node.name}`"
      >
        <el-upload
          v-if="!fieldIsDisabled(node.name)"
          :show-file-list="false"
          :http-request="(options: UploadRequestOptions) => handleUploadRequest(nodeFieldName(node), options)"
          multiple
          :data-testid="`runtime-upload-trigger-${node.name}`"
        >
          <el-button size="small" data-testid="runtime-upload-button">选择文件</el-button>
        </el-upload>
        <ul class="runtime-upload-list">
          <li
            v-for="file in uploadedFiles(node.name)"
            :key="file.id"
            class="runtime-upload-item"
            :data-testid="`runtime-upload-item-${node.name}-${file.id}`"
          >
            <a :href="file.url || undefined" target="_blank" rel="noopener" class="runtime-upload-link">{{
              file.name || `文件 #${file.id}`
            }}</a>
            <el-button
              v-if="!fieldIsDisabled(node.name)"
              size="small"
              link
              type="danger"
              :data-testid="`runtime-upload-remove-${node.name}-${file.id}`"
              @click="removeUploadedFile(node.name, file.id)"
            >
              移除
            </el-button>
          </li>
        </ul>
      </div>
      <div
        v-else-if="fields[node.name].type === 'richText'"
        class="runtime-richtext-wrap"
        :data-testid="`runtime-field-${node.name}`"
      >
        <div
          :ref="(el) => bindRichText(nodeFieldName(node), el)"
          class="runtime-richtext"
          :class="{ 'is-disabled': fieldIsDisabled(node.name) }"
          contenteditable="true"
          :data-testid="`runtime-richtext-${node.name}`"
          :data-placeholder="placeholderOf(fields[node.name], `请输入${fields[node.name].label}`)"
          @input="handleRichTextInput(node.name, $event)"
          @blur="handleRichTextBlur(node.name)"
        />
      </div>
      <div
        v-else-if="fields[node.name].type === 'signaturePad'"
        class="runtime-signature"
        :data-testid="`runtime-field-${node.name}`"
      >
        <canvas
          :ref="(el) => bindSignatureCanvas(nodeFieldName(node), el)"
          width="320"
          height="120"
          class="runtime-signature-canvas"
          :class="{ 'is-disabled': fieldIsDisabled(node.name) }"
          :data-testid="`runtime-signature-${node.name}`"
          @mousedown.prevent="startSignature(node.name, $event)"
          @mousemove="moveSignature(node.name, $event)"
          @mouseup="endSignature(node.name)"
          @mouseleave="endSignature(node.name)"
        />
        <div class="runtime-signature-actions">
          <span class="runtime-signature-tip">按住鼠标在画布上手写签名</span>
          <el-button
            v-if="!fieldIsDisabled(node.name)"
            size="small"
            link
            type="danger"
            :data-testid="`runtime-signature-clear-${node.name}`"
            @click="clearSignature(node.name)"
          >
            清除
          </el-button>
        </div>
        <img
          v-if="typeof values[node.name] === 'string' && values[node.name]"
          :src="String(values[node.name])"
          alt="签名预览"
          class="runtime-signature-preview"
          :data-testid="`runtime-signature-preview-${node.name}`"
        />
      </div>
    </el-form-item>
  </template>

  <template v-else-if="node.type === 'button'">
    <el-button
      v-if="node.position === 'formInline' && buttonDisplay(node)"
      :type="elButtonType(node.buttonStyle)"
      class="runtime-layout-button"
      :data-testid="`runtime-button-${buttonDisplay(node)!.testId}`"
      :data-button-id="node.buttonId"
      @click="buttonClickHandler?.(node)"
    >
      <MenuIcon
        v-if="buttonDisplay(node)!.icon"
        :icon="buttonDisplay(node)!.icon"
        icon-type="element"
        class="runtime-button-icon"
      />
      <span>{{ buttonDisplay(node)!.label }}</span>
    </el-button>
  </template>

  <ApprovalRecordPanel
    v-else-if="node.type === 'approvalRecord'"
    :form-id="formId ?? null"
    :record-id="recordId ?? null"
    :flow-instance-id="flowInstanceId ?? null"
    :title="node.title"
  />

  <RuntimeChartNode v-else-if="node.type === 'chart'" :node="node" />

  <RuntimeMermaidNode v-else-if="node.type === 'mermaid'" :node="node" />

  <RuntimeDisplayNode
    v-else-if="displayNode(node)"
    :node="displayNode(node)!"
    :values="values"
    :script-runner="scriptRunner"
  />

  <el-card v-else-if="node.type === 'group'" shadow="never" class="runtime-group" data-testid="runtime-group">
    <template #header>
      <span>{{ node.title || '分组' }}</span>
    </template>
    <RuntimeLayoutNode v-for="(child, index) in node.children" :key="index" :node="child" v-bind="childProps" />
  </el-card>

  <div v-else-if="node.type === 'flex'" class="runtime-flex" :style="flexStyle(node)" data-testid="runtime-flex">
    <RuntimeLayoutNode v-for="(child, index) in node.children" :key="index" :node="child" v-bind="childProps" />
  </div>

  <div
    v-else-if="node.type === 'flex2'"
    class="runtime-flex2"
    :style="{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: `${node.gap}px` }"
    data-testid="runtime-flex2"
  >
    <div v-for="(child, index) in node.children" :key="index" class="runtime-flex2-item" :style="flex2ItemStyle(node)">
      <RuntimeLayoutNode :node="child" v-bind="childProps" />
    </div>
  </div>

  <div v-else-if="node.type === 'cell'" class="runtime-cell" :style="cellStyle(node)" data-testid="runtime-cell">
    <RuntimeLayoutNode v-for="(child, index) in node.children" :key="index" :node="child" v-bind="childProps" />
  </div>

  <div
    v-else-if="node.type === 'inlineForm'"
    class="runtime-inline-form"
    :style="{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: `${node.gap}px` }"
    data-testid="runtime-inline-form"
  >
    <RuntimeLayoutNode v-for="(child, index) in node.children" :key="index" :node="child" v-bind="childProps" />
  </div>

  <el-row v-else-if="node.type === 'grid'" :gutter="16" class="runtime-grid" data-testid="runtime-grid">
    <el-col v-for="(cell, cellIndex) in node.cells" :key="cellIndex" :span="Math.max(1, Math.floor(24 / node.cols))">
      <RuntimeLayoutNode v-for="(child, index) in cell" :key="index" :node="child" v-bind="childProps" />
    </el-col>
  </el-row>

  <el-collapse v-else-if="node.type === 'collapse'" class="runtime-collapse" data-testid="runtime-collapse">
    <el-collapse-item v-for="(item, itemIndex) in node.items" :key="itemIndex" :title="item.title">
      <RuntimeLayoutNode v-for="(child, index) in item.children" :key="index" :node="child" v-bind="childProps" />
    </el-collapse-item>
  </el-collapse>

  <table v-else-if="node.type === 'table'" class="runtime-table" data-testid="runtime-table">
    <tbody>
      <tr v-for="(row, rowIndex) in tableRows(node)" :key="rowIndex">
        <td v-for="(cell, cellIndex) in row" :key="cellIndex" class="runtime-table-cell">
          <RuntimeLayoutNode v-if="cell" :node="cell" v-bind="childProps" />
        </td>
      </tr>
    </tbody>
  </table>

  <div
    v-else-if="node.type === 'space'"
    class="runtime-space"
    :style="{ height: `${node.size}px` }"
    data-testid="runtime-space"
  />

  <div v-else-if="node.type === 'text'" class="runtime-text" data-testid="runtime-text">{{ node.content }}</div>

  <component :is="`h${node.level}`" v-else-if="node.type === 'title'" class="runtime-title" data-testid="runtime-title">
    {{ node.content }}
  </component>

  <el-divider v-else-if="node.type === 'divider'" data-testid="runtime-divider">{{ node.content }}</el-divider>

  <el-alert
    v-else-if="node.type === 'alert'"
    :title="node.title"
    :description="node.description"
    :type="node.alertType"
    :closable="false"
    show-icon
    class="runtime-alert-node"
    data-testid="runtime-alert"
  />

  <div v-else-if="node.type === 'value'" class="runtime-value-node" data-testid="runtime-value">
    <span class="runtime-value-label">{{ node.label || '展示值' }}</span>
    <span class="runtime-value-content" data-testid="runtime-value-content">{{ formatValueNode(node) }}</span>
  </div>

  <div v-else-if="node.type === 'steps'" class="runtime-steps" data-testid="runtime-steps">
    <el-steps :active="stepIndex" finish-status="success" align-center class="runtime-steps-header">
      <el-step v-for="(step, index) in node.steps" :key="index" :title="step.title" />
    </el-steps>
    <div class="runtime-steps-body" :data-testid="`runtime-step-body-${stepIndex}`">
      <RuntimeLayoutNode
        v-for="(child, index) in activeStepChildren(node)"
        :key="`${stepIndex}-${index}`"
        :node="child"
        v-bind="childProps"
      />
    </div>
    <div class="runtime-steps-actions">
      <el-button v-if="stepIndex > 0" data-testid="runtime-step-prev" @click="goPrevStep">上一步</el-button>
      <el-button
        v-if="stepIndex < node.steps.length - 1"
        type="primary"
        :loading="stepValidating"
        data-testid="runtime-step-next"
        @click="goNextStep(node)"
      >
        下一步
      </el-button>
      <el-button v-else-if="stepSubmitHandler" type="primary" data-testid="runtime-step-submit" @click="submitSteps">
        提交
      </el-button>
    </div>
  </div>

  <div v-else-if="node.type === 'dialog'" class="runtime-dialog-node" data-testid="runtime-dialog-node">
    <el-button type="primary" plain data-testid="runtime-dialog-open" @click="dialogVisible = true">
      打开{{ node.title || '弹窗' }}
    </el-button>
    <el-dialog
      v-model="dialogVisible"
      :title="node.title || '弹窗'"
      width="680px"
      append-to-body
      class="runtime-popup-dialog"
    >
      <div class="runtime-popup-body" data-testid="runtime-dialog-body">
        <RuntimeLayoutNode v-for="(child, index) in node.children" :key="index" :node="child" v-bind="childProps" />
      </div>
    </el-dialog>
  </div>

  <div v-else-if="node.type === 'drawer'" class="runtime-drawer-node" data-testid="runtime-drawer-node">
    <el-button type="primary" plain data-testid="runtime-drawer-open" @click="drawerVisible = true">
      打开{{ node.title || '抽屉' }}
    </el-button>
    <el-drawer v-model="drawerVisible" :title="node.title || '抽屉'" size="480px" append-to-body>
      <div class="runtime-popup-body" data-testid="runtime-drawer-body">
        <RuntimeLayoutNode v-for="(child, index) in node.children" :key="index" :node="child" v-bind="childProps" />
      </div>
    </el-drawer>
  </div>

  <!-- eslint-disable-next-line vue/no-v-html -->
  <div
    v-else-if="node.type === 'html'"
    class="runtime-html"
    data-testid="runtime-html"
    v-html="safeHtml(node.content)"
  />

  <el-tag v-else-if="node.type === 'tag'" :type="node.tagType" class="runtime-tag-node" data-testid="runtime-tag">
    {{ node.content }}
  </el-tag>

  <img
    v-else-if="node.type === 'image'"
    :src="node.src"
    :alt="node.alt"
    :style="{ width: `${node.width}px` }"
    class="runtime-image-node"
    data-testid="runtime-image"
  />

  <div v-else-if="node.type === 'auxButton'" class="runtime-aux-button">
    <el-button
      :type="elButtonType(node.buttonStyle)"
      :data-testid="`runtime-aux-button-${node.label}`"
      @click="runAuxButtonClick(node)"
    >
      {{ node.label }}
    </el-button>
  </div>

  <div
    v-else-if="node.type === 'auxButtonGroup'"
    class="runtime-aux-button-group"
    data-testid="runtime-aux-button-group"
  >
    <el-button-group>
      <el-button
        v-for="(button, buttonIndex) in node.buttons"
        :key="buttonIndex"
        :type="elButtonType(button.buttonStyle)"
        :data-testid="`runtime-aux-button-${button.label}`"
        @click="runAuxButtonClick(button)"
      >
        {{ button.label }}
      </el-button>
    </el-button-group>
  </div>

  <el-tabs v-else-if="node.type === 'tabs'" class="runtime-tabs" data-testid="runtime-tabs">
    <el-tab-pane v-for="(tab, tabIndex) in node.tabs" :key="tabIndex" :label="tab.label">
      <RuntimeLayoutNode v-for="(child, index) in tab.children" :key="index" :node="child" v-bind="childProps" />
    </el-tab-pane>
  </el-tabs>

  <UserPickerDialog
    v-if="activePickerField && activePickerField.type === 'userPicker'"
    v-model="pickerVisible"
    :title="`选择${activePickerField.label}`"
    :selected-ids="pickerSelectedIds()"
    :multiple="pickerMultiple(activePickerField)"
    testid="runtime-user-picker"
    @confirm="handlePickerConfirm"
  />
  <DeptPickerDialog
    v-if="activePickerField && activePickerField.type === 'deptPicker'"
    v-model="pickerVisible"
    :title="`选择${activePickerField.label}`"
    :tree="options.depts"
    :selected-ids="pickerSelectedIds()"
    :multiple="pickerMultiple(activePickerField)"
    testid="runtime-dept-picker"
    @confirm="handlePickerConfirm"
  />
  <RolePickerDialog
    v-if="activePickerField && activePickerField.type === 'rolePicker'"
    v-model="pickerVisible"
    :title="`选择${activePickerField.label}`"
    :options="rolePickerOptions"
    :selected-ids="pickerSelectedIds()"
    :multiple="pickerMultiple(activePickerField)"
    testid="runtime-role-picker"
    @confirm="handlePickerConfirm"
  />
</template>

<style scoped>
.runtime-group {
  margin-bottom: 14px;
  border-radius: 10px;
}

.runtime-grid {
  margin-bottom: 4px;
}

.runtime-flex,
.runtime-flex2,
.runtime-inline-form {
  width: 100%;
  margin-bottom: 8px;
}

.runtime-flex2-item,
.runtime-cell {
  min-width: 0;
}

.runtime-tabs {
  margin-bottom: 12px;
}

.runtime-picker-trigger {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 32px;
  padding: 4px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  cursor: pointer;
  box-sizing: border-box;
}

.runtime-picker-trigger:hover {
  border-color: var(--lc-signal);
}

.runtime-picker-text {
  font-size: 13px;
  color: var(--lc-text);
}

.runtime-picker-trigger.is-empty .runtime-picker-text {
  color: var(--lc-text-muted);
}

.runtime-layout-button {
  margin-bottom: 10px;
}

.runtime-button-icon {
  margin-right: 4px;
}

.runtime-collapse,
.runtime-table,
.runtime-alert-node,
.runtime-tag-node,
.runtime-image-node,
.runtime-text,
.runtime-title,
.runtime-html,
.runtime-aux-button {
  margin-bottom: 12px;
}

.runtime-table {
  width: 100%;
  border-collapse: collapse;
}

.runtime-table-cell {
  border: 1px solid var(--lc-border);
  padding: 6px 8px;
  vertical-align: top;
}

.runtime-text {
  white-space: pre-line;
  color: var(--lc-text);
}

.runtime-html {
  color: var(--lc-text);
  overflow-wrap: anywhere;
}

.runtime-aux-button-group {
  margin-bottom: 12px;
}

.runtime-control-wrap {
  width: 100%;
}

.runtime-control-wrap > .el-cascader,
.runtime-control-wrap > .el-tree-select {
  width: 100%;
}

.runtime-tree {
  width: 100%;
  padding: 4px 6px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  box-sizing: border-box;
}

.runtime-upload {
  width: 100%;
}

.runtime-upload-list {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
}

.runtime-upload-item {
  display: flex;
  align-items: center;
  gap: 8px;
  line-height: 24px;
}

.runtime-upload-link {
  color: var(--lc-brand);
  text-decoration: none;
}

.runtime-richtext {
  min-height: 80px;
  padding: 6px 10px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  color: var(--lc-text);
  outline: none;
  box-sizing: border-box;
  overflow-wrap: anywhere;
}

.runtime-richtext:focus {
  border-color: var(--lc-signal);
}

.runtime-richtext.is-disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.runtime-signature {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.runtime-signature-canvas {
  width: 320px;
  max-width: 100%;
  height: 120px;
  border: 1px dashed var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
  cursor: crosshair;
  box-sizing: border-box;
}

.runtime-signature-canvas.is-disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.runtime-signature-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.runtime-signature-tip {
  font-size: 12px;
  color: var(--lc-text-muted);
}

.runtime-signature-preview {
  max-width: 200px;
  border: 1px solid var(--lc-border);
  border-radius: var(--lc-radius-sm);
  background: var(--lc-surface);
}

.is-linkage-disabled {
  opacity: 0.75;
}

.runtime-value-node {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--lc-text);
}

.runtime-value-label {
  color: var(--lc-text-muted);
}

.runtime-value-content {
  font-weight: 500;
}

.runtime-steps {
  width: 100%;
  margin-bottom: 14px;
}

.runtime-steps-header {
  margin-bottom: 14px;
}

.runtime-steps-body {
  display: flex;
  flex-direction: column;
}

.runtime-steps-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.runtime-dialog-node,
.runtime-drawer-node {
  margin-bottom: 12px;
}

.runtime-popup-body {
  display: flex;
  flex-direction: column;
}
</style>
