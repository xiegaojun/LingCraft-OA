export interface ApiEnvelope<T = unknown> {
  code: number;
  message: string;
  data: T;
}

/** 管理列表统一查询参数：page 从 1 开始；pageSize 仅 10/20/50/100（默认 10）；keyword 名称关键字；列排序（ADR-0026） */
export interface ListQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  /** 列排序字段（各列表接口白名单校验的逻辑字段名；缺省 createdAt） */
  sortField?: string;
  /** 列排序方向（仅 asc / desc；缺省 desc） */
  sortOrder?: 'asc' | 'desc';
}

/** 管理列表统一响应形状 */
export interface ListPage<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface UserInfo {
  id: number;
  username: string;
  name: string;
  /** 头像免登录直链（/files/<uuid>）；未设置头像时为 null（任务栏显示默认首字母头像） */
  avatarUrl: string | null;
  isSuperAdmin: boolean;
  /** 菜单权限：可访问菜单 id 集合（admin 为全部菜单） */
  menuIds: number[];
  /** 菜单权限：可访问内置菜单 code 集合（admin 为全部内置菜单） */
  menuCodes: string[];
  /** 按钮权限码集合：所有角色按钮权限的并集（admin 为全部按钮权限码） */
  buttonCodes: string[];
  /** 平台运行环境角色（LC_RUNTIME_ENV；可选字段兼容旧 fixture） */
  runtimeEnv?: 'development' | 'test' | 'production';
}

export interface LoginResult {
  token: string;
  expiresIn: number;
  user: UserInfo;
}

export type MenuContentType = 'builtin' | 'external' | 'form' | 'view' | 'dashboard';

/** 菜单图标来源类型：text=文字/emoji；element=Element Plus 图标名；svg=扁平彩色应用图标键；image=文件域图片直链 */
export type MenuIconType = 'text' | 'element' | 'svg' | 'image';

/** 菜单（GLOSSARY: 桌面上的一个应用图标，是用户打开功能的入口） */
export interface MenuItem {
  id: number;
  name: string;
  icon: string;
  iconType: MenuIconType;
  sort: number;
  contentType: MenuContentType;
  target: string | null;
  /** 目标名称：表单类型菜单为目标表单名称，其余为 null */
  targetName: string | null;
  code: string | null;
  isBuiltin: boolean;
}

/** 按钮所属：表单 / 视图 / 流程 / 菜单 */
export type ButtonCategory = 'form' | 'view' | 'flow' | 'menu';

/** 按钮位置：顶部工具栏 / 行操作 / 表单底部 / 表单内联 / 流程动作 */
export type ButtonPosition = 'toolbar' | 'row' | 'formFooter' | 'formInline' | 'flowAction';

/** 按钮类型：standard（标准，系统预置语义动作）/ custom（自定义，执行 JS 脚本） */
export type ButtonType = 'standard' | 'custom';

/** 按钮定义（GLOSSARY: 全局按钮目录中的按钮定义，含内置与自建，权限码全系统唯一） */
export interface ButtonItem {
  id: number;
  /** v1 兼容字段：遗留菜单内按钮的所属菜单 id（全局目录按钮为 null） */
  menuId: number | null;
  menuName: string;
  name: string;
  code: string;
  /** v1 兼容字段：遗留默认按钮标记（内置保护以 builtin 为准） */
  isDefault: boolean;
  icon: string;
  category: ButtonCategory;
  position: ButtonPosition;
  visible: boolean;
  type: ButtonType;
  builtin: boolean;
  script: string | null;
  sort: number;
}

/** 菜单按钮配置项与保存入参已随菜单按钮配置概念移除（v3）；旧按钮目录仅保留 ButtonItem 只读定义 */
export type UserStatus = 'enabled' | 'disabled';

/** 部门（GLOSSARY: 组织架构树中的一个节点） */
export interface DeptItem {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  /** 首位负责人 id（兼容旧字段） */
  leaderId: number | null;
  /** 首位负责人姓名（兼容旧字段） */
  leaderName: string | null;
  /** 负责人 id 集合（可多名，升序） */
  leaderIds: number[];
  /** 负责人姓名集合（与 leaderIds 顺序一致） */
  leaderNames: string[];
  /** 直属该部门的用户数（不含子部门；按用户-部门关系统计） */
  userCount: number;
  /** 数据权限开关：开启后本部门直属成员（含兼任成员）仅可见本人直接新建的业务数据（不含下级子部门） */
  dataPermission: boolean;
}

/** 部门树节点：children 为下级部门（按排序值升序） */
export interface DeptTreeNode extends DeptItem {
  children: DeptTreeNode[];
}

/** 轻量部门树节点：仅基础结构字段（含部门数据权限开关），供用户表单部门选择与部门下拉使用 */
export interface BasicDeptTreeNode {
  id: number;
  name: string;
  parentId: number | null;
  sort: number;
  dataPermission: boolean;
  children: BasicDeptTreeNode[];
}

/** 数据权限来源类型：用户自身开关 / 所属角色 / 所属部门 */
export type DataPermissionSourceType = 'self' | 'role' | 'dept';

/** 数据权限单个生效来源：关联实体 id（self 为 null）、名称与该来源自身开关状态 */
export interface DataPermissionSource {
  type: DataPermissionSourceType;
  id: number | null;
  name: string;
  enabled: boolean;
}

/** 用户（GLOSSARY: 系统账号，归属一个或多个部门、至多一个主部门；内置账号 admin 是超级管理员） */
export interface UserItem {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  /** 身份证号（18 位国标格式，选填） */
  idCard: string | null;
  /** 是否在线：最近 15 分钟内有认证请求 */
  online: boolean;
  /** 最近一次认证请求时间（ISO 字符串） */
  lastSeenAt: string | null;
  /** 主部门 id（兼容旧字段） */
  deptId: number | null;
  /** 主部门名称（兼容旧字段） */
  deptName: string | null;
  /** 所属部门 id 集合（主部门在前，其余按 id 升序） */
  deptIds: number[];
  /** 主部门 id（至多一个） */
  primaryDeptId: number | null;
  /** 所属部门名称集合（与 deptIds 顺序一致） */
  deptNames: string[];
  status: UserStatus;
  /** 数据权限开关（用户自身开关；内置超管 admin 始终为 false） */
  dataPermission: boolean;
  /** 实际是否受数据权限限制（自身/角色/部门开关并集，已含 admin 豁免） */
  dataPermissionRestricted: boolean;
  /** 生效来源明细：自身开关、全部关联角色与全部关联部门（含各自开关状态） */
  dataPermissionSources: DataPermissionSource[];
  isBuiltin: boolean;
  isSuperAdmin: boolean;
  /** 角色 id 集合（按角色 id 升序） */
  roleIds: number[];
  /** 角色名称集合（与 roleIds 顺序一致） */
  roleNames: string[];
}

/** 角色（GLOSSARY: 一组菜单权限与按钮权限的集合；用户权限为其全部角色权限的并集） */
export interface RoleItem {
  id: number;
  name: string;
  remark: string | null;
  /** 菜单权限：可访问菜单 id 集合 */
  menuIds: number[];
  /** 按钮权限（授权点）：按钮配置 id 集合 */
  buttonConfigIds: number[];
  /** v1 兼容按钮权限：按钮定义 id 集合（由按钮配置推导） */
  buttonIds: number[];
  /** 引用该角色的用户数（大于 0 时不可删除） */
  userCount: number;
  /** 数据权限开关：开启后引用该角色的用户仅能查看本人直接新建的业务数据 */
  dataPermission: boolean;
}

/** 角色候选项（用户管理分配角色使用） */
export interface RoleOption {
  id: number;
  name: string;
  /** 角色备注（带出字段「备注」源；无备注为 null） */
  remark?: string | null;
}

/** 角色授权树：按钮配置节点（菜单下的按钮配置，含本地名称/类型/有效权限码） */
export interface RoleGrantButtonNode {
  key: string;
  nodeType: 'button';
  /** 与 configId 相同（按钮配置 id，授权保存值） */
  id: number;
  configId: number;
  menuId: number;
  buttonId: number;
  /** 按钮定义名称 */
  name: string;
  /** 生效本地名称（配置本地覆盖 ?? 按钮定义名称） */
  label: string;
  type: ButtonType;
  /** 有效权限码：标准按钮 menu:<menuId>:<action>；自定义按钮为定义 code */
  code: string;
  buttonCode: string;
  icon: string;
  position: ButtonPosition;
  visible: boolean;
  ownerType: 'menu' | 'form' | 'view';
  ownerId: number;
  sort: number;
}

/** 角色授权树：菜单节点（父节点，children 为聚合的按钮配置） */
export interface RoleGrantMenuNode {
  key: string;
  nodeType: 'menu';
  id: number;
  name: string;
  code: string | null;
  icon: string;
  iconType: MenuIconType;
  contentType: MenuContentType;
  children: RoleGrantButtonNode[];
}

/** 角色授权候选项：权限树（菜单 → 按钮配置）与 v1 兼容的全量菜单 */
export interface RoleGrantOptions {
  tree: RoleGrantMenuNode[];
  /** v1 兼容字段（页面使用 tree） */
  menus: MenuItem[];
}

/** 用户管理候选项：轻量部门树与角色列表 */
export interface UserOptions {
  depts: BasicDeptTreeNode[];
  roles: RoleOption[];
}

/** 组织架构候选项：用户列表（设置部门负责人） */
export interface DeptUserOption {
  id: number;
  name: string;
  username: string;
  status: UserStatus;
}

export interface DeptOptions {
  users: DeptUserOption[];
}

/** 表单候选项（新建表单类菜单选择目标表单） */
export interface FormOption {
  id: number;
  name: string;
}

/** 表单字段类型（原子/组合/业务组件 → 物理列类型映射见服务端规范化元数据） */
export type FormFieldType =
  | 'input'
  | 'textarea'
  | 'password'
  | 'number'
  | 'rate'
  | 'slider'
  | 'colorPicker'
  | 'date'
  | 'datetime'
  | 'time'
  | 'dateRange'
  | 'timeRange'
  | 'radio'
  | 'checkbox'
  | 'select'
  | 'multiSelect'
  | 'cascader'
  | 'transfer'
  | 'tree'
  | 'treeSelect'
  | 'upload'
  | 'richText'
  | 'signaturePad'
  | 'switch'
  | 'userSelect'
  | 'deptSelect'
  | 'userPicker'
  | 'deptPicker'
  | 'rolePicker'
  | 'relation'
  | 'serial'
  | 'hidden'
  | 'subform'
  | 'mention'
  | 'segmented'
  | 'autoId'
  | 'city'
  | 'tdtMap'
  | 'dataTable'
  | 'vxeTable'
  | 'dataSelect'
  | 'tableForm'
  | 'tableFormPro'
  | 'nestedTableForm'
  | 'nestedSubTableForm'
  | 'infiniteTableForm';

/** 业务组件字段类型（用户选择、部门选择、弹窗选择器、关联表单、流水号）；隐藏域/子表单不在此列 */
export const BUSINESS_FIELD_TYPES: FormFieldType[] = [
  'userSelect',
  'deptSelect',
  'userPicker',
  'deptPicker',
  'rolePicker',
  'relation',
  'serial',
];

export function isBusinessFieldType(type: FormFieldType): boolean {
  return BUSINESS_FIELD_TYPES.includes(type);
}

export interface FieldOption {
  label: string;
  value: string;
}

/** 数据表格列配置（dataTable / fcVxeDataTable 共用，自定 schema） */
export interface FormTableColumn {
  field: string;
  label: string;
  width: number | null;
  sortable: boolean;
}

export type FormTableScalar = string | number | boolean | null;

/** 数据表格数据行（标量单元格；树表模式下 children 为子行数组） */
export type FormTableRow = { [key: string]: FormTableScalar | FormTableRow[] };

/** 数据表格配置（自定 schema：列、静态数据/接口地址、分页、选择、行键、树表） */
export interface FormTableConfig {
  columns: FormTableColumn[];
  rows: FormTableRow[];
  fetchUrl: string;
  /** 每页条数（0 表示不分页） */
  pageSize: number;
  selectable: 'none' | 'single' | 'multi';
  rowKey: string;
  tree: boolean;
}

export type FieldDefaultValue =
  | string
  | number
  | boolean
  | string[]
  | number[]
  | Array<string | number>
  | Record<string, string | number | boolean>
  | Array<Record<string, unknown>>
  | null;

/** 子表单子字段元数据（标签/列名/类型/必填/选项子集；不含子表单本身，不可嵌套） */
export interface SubFormField {
  name: string;
  label: string;
  type: Exclude<
    FormFieldType,
    | 'userSelect'
    | 'deptSelect'
    | 'userPicker'
    | 'deptPicker'
    | 'rolePicker'
    | 'relation'
    | 'serial'
    | 'hidden'
    | 'subform'
  >;
  required: boolean;
  options: FieldOption[];
}

/** 弹窗选择器带出字段映射：选中后把 source 指代的数据写入当前表单 target 字段（多选写为英文逗号分隔字符串） */
export interface PickerCarryOver {
  source: string;
  target: string;
}

/** 表格表单行配置（自定 schema：最小/最大行数、行号、行复制） */
export interface FormRowConfig {
  minRows: number;
  /** 最大行数（null 表示不限） */
  maxRows: number | null;
  showRowNumber: boolean;
  copyable: boolean;
}

/** 表单字段元数据（后端校验并规范化后的白名单属性） */
export interface FormField {
  name: string;
  label: string;
  type: FormFieldType;
  required: boolean;
  defaultValue: FieldDefaultValue;
  placeholder: string;
  options: FieldOption[];
  /** 隐藏/停用：运行时不显示、不接受输入，物理列与历史数据保留 */
  hidden: boolean;
  /** 关联表单：目标表单 id（仅 relation 字段存在） */
  targetFormId?: number;
  /** 流水号：前缀（仅 serial 字段存在，可为空串） */
  serialPrefix?: string;
  /** 弹窗选择器：是否多选（userPicker/deptPicker 默认单选可配多选；rolePicker 默认多选可配单选） */
  multiple?: boolean;
  /** 弹窗选择器：带出字段映射（源字段 → 目标字段） */
  carryOver?: PickerCarryOver[];
  /** 子表单：嵌套子字段元数据（整列保存为 JSON 数组；不可嵌套子表单） */
  subFields?: SubFormField[];
  /** 组件事件脚本（事件名 → 用户脚本，如 change/click）；保存时仅做语法编译校验，不执行 */
  events?: Record<string, string>;
  /** 校验规则（长度/正则/自定义正则） */
  rules?: Array<{ type: 'minLength' | 'maxLength' | 'pattern' | 'custom'; value: number | string; message?: string }>;
  /** 组件样式（id/class/行内样式） */
  style?: { id?: string; className?: string; style?: string };
  /** 自定义 props（透传给运行时控件，保留属性除外） */
  props?: Record<string, string | number | boolean>;
  /** 字段联动：显隐（show/hide）与禁用（disable/enable）条件组（统一 15 种运算符语义；show/disable 为旧形态兼容） */
  control?: {
    show?: { logic: 'and' | 'or'; conditions: Array<{ field: string; operator: string; value?: unknown }> };
    hide?: { logic: 'and' | 'or'; conditions: Array<{ field: string; operator: string; value?: unknown }> };
    disable?: { logic: 'and' | 'or'; conditions: Array<{ field: string; operator: string; value?: unknown }> };
    enable?: { logic: 'and' | 'or'; conditions: Array<{ field: string; operator: string; value?: unknown }> };
  };
  /** 计算字段公式（安全表达式，不执行任意 JS） */
  computed?: string;
  /** 数据表格配置（仅 dataTable / vxeTable 字段携带） */
  tableConfig?: FormTableConfig;
  /** 表格表单行配置（仅 tableForm 族字段携带） */
  rowConfig?: FormRowConfig;
  /** 嵌套表格表单：每行 nestedRows 的列元数据（仅 nestedTableForm / nestedSubTableForm 携带） */
  nestedSubFields?: SubFormField[];
}

/** 按钮节点本地样式（映射 Element Plus 按钮类型） */
export type FormButtonStyle = 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'info';

/** 按钮节点在表单内的位置：表单内联（布局节点原位）或表单底部动作区 */
export type FormButtonPosition = 'formInline' | 'formFooter';

/** 按钮业务组件布局节点（旧目录引用/内置标准动作/内联自定义按钮，不建业务列） */
export interface FormButtonLayoutNode {
  type: 'button';
  /** 旧按钮目录定义 id（兼容 v2）；内联自定义按钮或标准动作节点为 0 */
  buttonId: number;
  /** 内置标准动作键（save/saveDraft/submit/reset） */
  action?: string | null;
  /** 内联自定义按钮键（权限码 menu:<menuId>:custom:<key>） */
  key?: string;
  /** 本地显示名称覆盖（空串时使用按钮定义名称） */
  label: string;
  /** 本地图标覆盖（Element 图标名，空串时使用按钮定义图标） */
  icon: string;
  buttonStyle: FormButtonStyle;
  position: FormButtonPosition;
  events?: Record<string, string>;
}

/** 审批记录业务组件布局节点（只读：按当前记录展示流程进度与审批历史，不建业务列、不参与保存入参） */
export interface FormApprovalRecordLayoutNode {
  type: 'approvalRecord';
  /** 组件标题（默认「审批记录」） */
  title: string;
}

/** 表单图表组件类型（ECharts 10 种；pie 通过 doughnut 支持环形图） */
export type FormChartType =
  'line' | 'area' | 'bar' | 'stripe' | 'pie' | 'funnel' | 'gauge' | 'radar' | 'scatter' | 'custom';

/** 图表布局节点（展示类组件：不建业务列、不入记录入参；data 为规范化后的静态数据配置） */
export interface FormChartLayoutNode {
  type: 'chart';
  chartType: FormChartType;
  /** 图表卡片标题（空串不显示标题区） */
  title: string;
  /** 图表高度（px） */
  height: number;
  showLegend: boolean;
  showLabel: boolean;
  smooth: boolean;
  doughnut: boolean;
  data: Record<string, unknown>;
}

/** Mermaid 图表类型（9 种） */
export type FormMermaidDiagramType =
  | 'flowDiagram'
  | 'sequenceDiagram'
  | 'classDiagram'
  | 'stateDiagram'
  | 'quadrantDiagram'
  | 'mindmapDiagram'
  | 'timelineDiagram'
  | 'packetDiagram'
  | 'kanbanDiagram';

/** Mermaid 主题：auto 跟随应用双主题，其余为 Mermaid 内置主题 */
export type FormMermaidTheme = 'auto' | 'default' | 'dark' | 'forest' | 'neutral' | 'base';

/** Mermaid 布局节点（展示类组件：存源码/初始化配置/主题，不建业务列） */
export interface FormMermaidLayoutNode {
  type: 'mermaid';
  diagramType: FormMermaidDiagramType;
  /** 图表卡片标题（空串不显示标题区） */
  title: string;
  /** Mermaid 源码（保留原始缩进与换行） */
  content: string;
  /** Mermaid 初始化配置（普通 JSON 对象） */
  config: Record<string, unknown>;
  theme: FormMermaidTheme;
}

/** 辅助按钮节点（非业务数据：不建列、不入记录入参；点击可执行用户脚本） */
export interface FormAuxButtonItem {
  label: string;
  buttonStyle: FormButtonStyle;
  events?: Record<string, string>;
}

export type FormFlexDirection = 'row' | 'column';
export type FormFlexJustify = 'start' | 'center' | 'end' | 'between' | 'around' | 'evenly';
export type FormFlexAlign = 'start' | 'center' | 'end' | 'stretch';

/** 弹性布局容器（fcFlex：方向/水平对齐/垂直对齐/换行/间距，可容纳任意子节点） */
export interface FormFlexLayoutNode {
  type: 'flex';
  direction: FormFlexDirection;
  justify: FormFlexJustify;
  align: FormFlexAlign;
  wrap: boolean;
  gap: number;
  children: FormLayoutNode[];
}

/** 等分弹性布局容器（fcFlex2：按列数等分自动换行，可容纳任意子节点） */
export interface FormFlex2LayoutNode {
  type: 'flex2';
  cols: number;
  gap: number;
  children: FormLayoutNode[];
}

/** 布局单元容器（fcCell：按 24 栅格占比分配宽度，可容纳任意子节点） */
export interface FormCellLayoutNode {
  type: 'cell';
  span: number;
  children: FormLayoutNode[];
}

/** 行内表单容器（fcInlineForm：子节点同行排列自动换行，可容纳任意子节点） */
export interface FormInlineFormLayoutNode {
  type: 'inlineForm';
  gap: number;
  children: FormLayoutNode[];
}

export type FormLinkType = 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'info';
export type FormTooltipPlacement = 'top' | 'bottom' | 'left' | 'right';
export type FormTooltipEffect = 'dark' | 'light';
export type FormAvatarShape = 'circle' | 'square';
export type FormParagraphAlign = 'left' | 'center' | 'right';

/** 统计数值展示节点（elStatistic：标题/数值/精度/前后缀，不建业务列） */
export interface FormStatisticLayoutNode {
  type: 'statistic';
  title: string;
  value: number;
  precision: number;
  prefix: string;
  suffix: string;
}

/** 链接展示节点（elLink：文字 + 安全地址，仅允许 http(s):// 或站内路径） */
export interface FormLinkLayoutNode {
  type: 'link';
  content: string;
  href: string;
  linkType: FormLinkType;
  underline: boolean;
}

/** 文字提示展示节点（elTooltip：展示文字 + 悬停提示内容） */
export interface FormTooltipLayoutNode {
  type: 'tooltip';
  content: string;
  text: string;
  placement: FormTooltipPlacement;
  effect: FormTooltipEffect;
}

/** 水印展示节点（elWatermark：平铺水印区域） */
export interface FormWatermarkLayoutNode {
  type: 'watermark';
  content: string;
  fontSize: number;
  opacity: number;
  rotate: number;
  gap: number;
  height: number;
}

/** 头像展示节点（elAvatar：图片或文字头像） */
export interface FormAvatarLayoutNode {
  type: 'avatar';
  src: string;
  text: string;
  shape: FormAvatarShape;
  size: number;
}

/** 描述列表展示节点（elDescriptions：标签-内容对） */
export interface FormDescriptionsLayoutNode {
  type: 'descriptions';
  title: string;
  columns: number;
  border: boolean;
  items: Array<{ label: string; value: string }>;
}

/** 段落展示节点（paragraph：保留换行的多行文本） */
export interface FormParagraphLayoutNode {
  type: 'paragraph';
  content: string;
  align: FormParagraphAlign;
}

export type FormBarcodeFormat = 'CODE128' | 'CODE39' | 'EAN13';
export type FormQrcodeLevel = 'L' | 'M' | 'Q' | 'H';
export type FormDropdownTrigger = 'click' | 'hover';

/** Markdown 展示节点（运行时经 marked + DOMPurify 安全渲染，防 XSS） */
export interface FormMarkdownLayoutNode {
  type: 'markdown';
  title: string;
  content: string;
}

/** 条形码展示节点（barCodeBox：运行时由 JsBarcode 渲染 SVG） */
export interface FormBarcodeLayoutNode {
  type: 'barcode';
  content: string;
  format: FormBarcodeFormat;
  width: number;
  height: number;
  showText: boolean;
}

/** 二维码展示节点（qrCodeBox：运行时由 qrcode 生成图片） */
export interface FormQrcodeLayoutNode {
  type: 'qrcode';
  content: string;
  size: number;
  level: FormQrcodeLevel;
}

/** 音频展示节点（audioBox：文件域直链或 http(s) 地址） */
export interface FormAudioLayoutNode {
  type: 'audio';
  title: string;
  src: string;
  autoplay: boolean;
  loop: boolean;
}

/** 视频展示节点（videoBox：文件域直链或 http(s) 地址） */
export interface FormVideoLayoutNode {
  type: 'video';
  title: string;
  src: string;
  poster: string;
  width: number;
  height: number;
  controls: boolean;
  autoplay: boolean;
  muted: boolean;
  loop: boolean;
}

/** iframe 内嵌页面节点（iframeBox：仅允许 http(s) 地址） */
export interface FormIframeLayoutNode {
  type: 'iframe';
  title: string;
  src: string;
  height: number;
  allowFullscreen: boolean;
}

/** 下拉菜单项（label/value/disabled，点击可执行用户脚本） */
export interface FormDropdownItem {
  label: string;
  value: string;
  disabled: boolean;
  events?: Record<string, string>;
}

/** 下拉菜单展示节点（fcDropdown：按钮 + 菜单项，点击菜单项可执行用户脚本） */
export interface FormDropdownLayoutNode {
  type: 'dropdown';
  label: string;
  trigger: FormDropdownTrigger;
  buttonStyle: FormButtonStyle;
  items: FormDropdownItem[];
}

/** 中文大写金额展示节点（chineseAmount：静态金额或按来源字段金额转人民币大写） */
export interface FormChineseAmountLayoutNode {
  type: 'chineseAmount';
  title: string;
  source: string;
  amount: number;
}

/** 时长展示节点（duration：静态秒数或按来源字段秒数格式化） */
export interface FormDurationLayoutNode {
  type: 'duration';
  title: string;
  source: string;
  seconds: number;
}

/** 展示类布局节点联合类型（不建业务列、不入记录入参） */
export type FormDisplayLayoutNode =
  | FormStatisticLayoutNode
  | FormLinkLayoutNode
  | FormTooltipLayoutNode
  | FormWatermarkLayoutNode
  | FormAvatarLayoutNode
  | FormDescriptionsLayoutNode
  | FormParagraphLayoutNode
  | FormMarkdownLayoutNode
  | FormBarcodeLayoutNode
  | FormQrcodeLayoutNode
  | FormAudioLayoutNode
  | FormVideoLayoutNode
  | FormIframeLayoutNode
  | FormDropdownLayoutNode
  | FormChineseAmountLayoutNode
  | FormDurationLayoutNode;

export type FormAlertType = 'success' | 'info' | 'warning' | 'error';
export type FormTagType = 'primary' | 'success' | 'info' | 'warning' | 'danger';

/** 表单布局节点：字段引用、布局容器、辅助展示节点（不建业务列）与业务组件节点 */
export type FormLayoutNode =
  | { type: 'field'; name: string }
  | { type: 'group'; title: string; children: FormLayoutNode[] }
  | { type: 'grid'; cols: number; cells: FormLayoutNode[][] }
  | { type: 'tabs'; tabs: Array<{ label: string; children: FormLayoutNode[] }> }
  | { type: 'collapse'; items: Array<{ title: string; children: FormLayoutNode[] }> }
  | { type: 'table'; cols: number; cells: FormLayoutNode[] }
  | { type: 'steps'; steps: Array<{ title: string; children: FormLayoutNode[] }> }
  | { type: 'dialog'; title: string; children: FormLayoutNode[] }
  | { type: 'drawer'; title: string; children: FormLayoutNode[] }
  | FormFlexLayoutNode
  | FormFlex2LayoutNode
  | FormCellLayoutNode
  | FormInlineFormLayoutNode
  | { type: 'value'; label: string; target: string }
  | { type: 'space'; size: number }
  | { type: 'text'; content: string }
  | { type: 'title'; content: string; level: number }
  | { type: 'divider'; content: string }
  | { type: 'alert'; title: string; description: string; alertType: FormAlertType }
  | { type: 'html'; content: string }
  | { type: 'tag'; content: string; tagType: FormTagType }
  | { type: 'image'; src: string; alt: string; width: number }
  | ({ type: 'auxButton' } & FormAuxButtonItem)
  | { type: 'auxButtonGroup'; buttons: FormAuxButtonItem[] }
  | FormButtonLayoutNode
  | FormApprovalRecordLayoutNode
  | FormChartLayoutNode
  | FormMermaidLayoutNode
  | FormDisplayLayoutNode;

/** 表单动作按钮配置（提交/重置按钮的显隐与文案；text 为空时使用默认文案） */
export interface FormActionButtonSetting {
  visible: boolean;
  text: string;
}

/** 表单级配置：标签位置/宽度、尺寸、隐藏必填星号、提交/重置按钮与表单事件脚本 */
export interface FormSettings {
  labelPosition: 'top' | 'left' | 'right';
  labelWidth: string;
  size: 'small' | 'default' | 'large';
  hideRequiredAsterisk: boolean;
  submitButton: FormActionButtonSetting;
  resetButton: FormActionButtonSetting;
  events?: Record<string, string>;
}

/**
 * 表单按钮配置（v3）：
 * - 标准/旧目录按钮引用：`{ buttonId, label, icon, visible, sort }`；
 * - 内联自定义按钮：`{ action: null, buttonId: 0, key, label, icon, buttonStyle, position, visible, sort, events }`
 *   （权限码 `menu:<menuId>:custom:<key>`，事件仅 click，函数源码 `function onClick($inject){...}`）。
 */
export interface FormButtonConfig {
  action?: string | null;
  buttonId: number;
  /** 内联自定义按钮键（仅内联自定义按钮；表单内唯一） */
  key?: string;
  /** 本地显示名称覆盖（空串时使用按钮定义名称；内联自定义按钮必填） */
  label: string;
  /** 本地图标覆盖（Element 图标名，空串时使用按钮定义图标） */
  icon: string;
  /** 是否在表单运行时显示 */
  visible: boolean;
  /** 排序值（升序展示） */
  sort: number;
  /** 按钮样式（内联自定义按钮） */
  buttonStyle?: FormButtonStyle;
  /** 按钮位置（内联自定义按钮） */
  position?: FormButtonPosition;
  /** 内联自定义按钮事件脚本（仅 click） */
  events?: Record<string, string>;
}

/** 表单 form-create rule JSON 节点（规范化后的白名单结构） */
export type FormRuleNode = Record<string, unknown>;

/** 表单级 form-create option 配置（安全 JSON） */
export type FormRuleOption = Record<string, unknown>;

/** 表单 rule 契约包裹：rule 数组 + option（兼容仅 rule 数组） */
export interface FormRuleBundle {
  rule: FormRuleNode[];
  option?: FormRuleOption;
}

/** 表单（GLOSSARY: 一类业务数据的结构定义及其录入界面；一个表单拥有唯一一张业务数据表） */
export interface FormItem {
  id: number;
  name: string;
  tableName: string;
  /** 由 rule 派生的规范化字段元数据读模型（兼容既有视图/流程/运行时） */
  fields: FormField[];
  /** 由 rule 派生的规范化布局读模型 */
  layout: FormLayoutNode[];
  /** 规范化 form-create rule JSON（新契约；旧表单读取时自动转换） */
  rule: FormRuleNode[];
  /** 表单级 form-create option 配置（默认 {}） */
  option: FormRuleOption;
  /** 启用草稿：绑定流程的表单新建时先保存草稿，草稿详情可保存并提交审批（无流程表单不受开关影响） */
  draftEnabled: boolean;
  /** 表单按钮配置（未配置时后端返回默认配置：提交/保存/保存草稿） */
  buttons: FormButtonConfig[];
  /** 表单级配置（标签位置/宽度、尺寸、必填星号、提交/重置按钮、表单事件） */
  settings: FormSettings;
  /** 指向该表单的表单菜单 id（表单内联自定义按钮授权上下文；仅详情接口返回） */
  formMenuIds?: number[];
  createdAt: string | null;
  updatedAt: string | null;
}

/** 业务记录：字段值按列名返回，系统字段为驼峰命名 */
export interface FormRecordItem {
  id: number;
  createdBy: number | null;
  createdAt: string | null;
  updatedBy: number | null;
  updatedAt: string | null;
  flowStatus: string;
  flowInstanceId: number | null;
  [field: string]: unknown;
}

export interface FormRecordPage {
  list: FormRecordItem[];
  total: number;
  page: number;
  pageSize: number;
}

/** 业务组件「用户选择」候选项：启用用户（含带出字段所需的账号/手机/邮箱/所属部门/角色/状态） */
export interface FormUserOption {
  id: number;
  name: string;
  username: string;
  phone: string | null;
  email: string | null;
  deptId: number | null;
  deptName: string | null;
  roleIds: number[];
  roleNames: string[];
  status: string;
}

/**
 * 业务组件「用户选择」树形候选项：部门分组节点（disabled，不可选）与用户叶子节点（isUser，可选）。
 * key 在整棵树内唯一（部门 d-<id> / 用户 u-<id>）；value 为用户 id（用户叶子）或部门 id（分组节点）。
 */
export interface FormUserTreeNode {
  key: string;
  value: number;
  name: string;
  isUser: boolean;
  disabled?: boolean;
  children?: FormUserTreeNode[];
}

/** 业务组件「关联表单」记录候选项：目标记录 id 与推导标题 */
export interface FormRelationRecordOption {
  id: number;
  title: string;
}

/** 视图列格式化方式：无 / 日期格式 / 选项文本 / 开关 / 关联字段标题 */
export type ViewColumnFormat = 'none' | 'date' | 'option' | 'switch' | 'relation';

/** 视图数据源类型：单个表单 / 组合多个表单（关联表单 LEFT JOIN）/ 自定义 API */
export type ViewSourceType = 'single' | 'join' | 'api';

/** 自定义 API 数据源请求方法 */
export type ViewApiMethod = 'GET' | 'POST';

/** 自定义 API 数据源请求头 */
export interface ViewApiHeader {
  name: string;
  value: string;
}

/** 自定义 API 数据源配置（后端代理请求；GET 参数走查询串、POST 走 JSON 请求体） */
export interface ViewApiConfig {
  url: string;
  method: ViewApiMethod;
  headers: ViewApiHeader[];
  pageParam: string;
  pageSizeParam: string;
  listPath: string;
  totalPath: string | null;
  timeoutMs: number;
}

/** 统一条件运算符（15 种；按字段类型白名单支持）：视图筛选 / 看板筛选 / 流程条件 / API 视图共用 */
export type ViewFilterOperator =
  | 'eq'
  | 'ne'
  | 'contains'
  | 'notContains'
  | 'startsWith'
  | 'endsWith'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'isNull'
  | 'notNull'
  | 'in'
  | 'notIn';

/** 视图搜索项控件类型（缺省按表单字段组件类型映射，可手动覆盖为简单控件） */
export type ViewControlType =
  'input' | 'number' | 'select' | 'multiSelect' | 'date' | 'datetime' | 'switch' | 'user' | 'dept' | 'relation';

/** 视图表格选择模式：无 / 单选 / 多选 */
export type ViewSelectionMode = 'none' | 'single' | 'multi';

/** 视图显式关联关系：主表字段 = 被关联表字段（LEFT JOIN），被关联表按别名寻址 alias.field */
export interface ViewJoin {
  alias: string;
  formId: number;
  leftField: string;
  rightField: string;
}

/** 视图按钮位置：工具栏 / 行操作 */
export type ViewButtonPosition = 'toolbar' | 'row';

/**
 * 视图按钮配置（固定标准按钮按动作键 action 引用，可本地改名/图标/位置/显隐/排序；label/icon 空串取定义默认）。
 * 内联自定义按钮：action 为 null、buttonId 为 0，带视图内唯一按钮键 key 与事件脚本 events（仅 click，
 * `function onClick($inject){...}`），随视图保存；旧全局自定义按钮兼容项 action 为 null 且无 key。
 */
export interface ViewButtonConfig {
  /** 标准按钮动作键（add/edit/delete/view/import/importTemplate/export/batchDelete）；自定义按钮为 null */
  action: string | null;
  buttonId: number;
  /** 内联自定义按钮键（仅内联自定义按钮；视图内唯一，权限码 menu:<menuId>:custom:<key>） */
  key?: string;
  label: string;
  icon: string;
  position: ViewButtonPosition;
  visible: boolean;
  sort: number;
  /** 仅「导入模板」按钮可配置：站内 /files/<uuid> 或 http(s) URL */
  templateUrl: string;
  /** 内联自定义按钮事件脚本（事件名 → 函数源码，仅 click）；其它按钮不携带 */
  events?: Record<string, string>;
}

/** 视图设计器固定标准按钮选项（8 个固定集合；default 标记新建默认带入的前 4 个） */
export interface ViewStandardButtonOption {
  buttonId: number;
  action: string;
  name: string;
  icon: string;
  position: ViewButtonPosition;
  default: boolean;
}

/** 视图导入校验错误行 */
export interface ViewImportRowError {
  row: number;
  message: string;
}

/** 视图导入结果：全量校验存在错误时 imported 为 0 且不写入任何记录 */
export interface ViewImportResult {
  total: number;
  imported: number;
  errors: ViewImportRowError[];
}

/** 视图列配置 */
export interface ViewColumn {
  field: string;
  title: string;
  visible: boolean;
  order: number;
  width: number | null;
  format: ViewColumnFormat;
  /** 仅 format = 'date' 时生效的日期格式（YYYY/MM/DD/HH/mm/ss 组合），null 按字段类型默认 */
  dateFormat: string | null;
}

/** 视图顶部搜索项（label/param 仅自定义 API 数据源使用：显示名称与映射的查询参数名） */
export interface ViewSearchItem {
  field: string;
  operator: ViewFilterOperator;
  control: ViewControlType;
  label?: string;
  param?: string;
}

/** 视图数据查询筛选条件 */
export interface ViewFilter {
  field: string;
  operator: ViewFilterOperator;
  value: unknown;
}

/**
 * 视图（GLOSSARY: 面向列表页的查询定义：列配置、顶部搜索项与数据源）。
 * sourceType: single（formId 单表单）/ join（formId 主表单 + 关联表单组合字段 `relation.target`）/ api（formId 为 null，apiConfig）。
 */
export interface ViewItem {
  id: number;
  name: string;
  sourceType: ViewSourceType;
  formId: number | null;
  formName: string | null;
  apiConfig: ViewApiConfig | null;
  /** 显式关联关系配置（仅 join；空数组表示沿用旧的经关联表单字段自动 JOIN） */
  joins: ViewJoin[];
  /** 表格选择模式 */
  selectionMode: ViewSelectionMode;
  columns: ViewColumn[];
  searchItems: ViewSearchItem[];
  /** 视图按钮配置（未配置时为默认按钮：新增/编辑/删除/查看） */
  buttons: ViewButtonConfig[];
  /** 组合视图（join）被关联表单字段元数据（旧：relation.target；显式关联：alias.field），供运行时格式化/标签使用 */
  joinedFields: FormField[];
  pageSize: number;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 视图保存入参 */
export interface ViewPayload {
  name: string;
  sourceType: ViewSourceType;
  formId?: number | null;
  apiConfig?: ViewApiConfig | null;
  joins?: ViewJoin[];
  selectionMode?: ViewSelectionMode;
  columns: ViewColumn[];
  searchItems: ViewSearchItem[];
  buttons?: ViewButtonConfig[];
  pageSize: number;
}

/** 视图设计器候选项：未删除表单及其字段元数据 */
export interface ViewFormOption {
  id: number;
  name: string;
  fields: FormField[];
}

/** 视图候选项（菜单管理选择目标视图） */
export interface ViewOption {
  id: number;
  name: string;
}

/** 视图运行时按钮（视图配置 + 菜单按钮配置 + 兼容视图级配置，后端已按当前用户生效权限码过滤） */
export interface ViewRuntimeButtonItem {
  configId: number;
  buttonId: number;
  /** 内联自定义按钮键（仅内联自定义按钮；标准/旧兼容按钮为 null） */
  key: string | null;
  /** 生效显示名称（本地覆盖优先，否则取按钮定义名称） */
  label: string;
  /** 生效图标（本地覆盖优先，否则取按钮定义图标） */
  icon: string;
  /** 生效权限码（标准按钮 menu:<menuId>:<动作键>；内联自定义按钮 menu:<menuId>:custom:<key>；旧自定义按钮为定义 code） */
  code: string;
  /** 按钮类型：standard 内置语义动作 / custom 执行用户脚本或事件 */
  type: ButtonType;
  /** 标准按钮语义动作键（add/edit/delete/view/import/importTemplate/export/batchDelete 等）；自定义按钮为 null */
  action: string | null;
  /** 仅「导入模板」按钮可配置：站内 /files/<uuid> 或 http(s) URL */
  templateUrl: string | null;
  /** 旧自定义按钮保存的用户脚本（可为空；内联自定义按钮为 null） */
  script: string | null;
  /** 内联自定义按钮事件脚本（事件名 → 函数源码，仅 click）；标准/旧兼容按钮为 null */
  events: Record<string, string> | null;
  position: ButtonPosition;
  sort: number;
  /** 配置来源：view 视图按钮配置/默认按钮；menu 菜单按钮配置 */
  source: 'view' | 'menu';
}

/** 流程节点类型（v3 DSL）：开始 / 审批 / 结束 */
export type FlowNodeType = 'start' | 'approval' | 'end';

/** 旧版 DSL 节点类型（仅供在途实例快照与旧定义展示兼容）：抄送 / 条件分支 */
export type LegacyFlowNodeType = 'cc' | 'condition';

/** 抄送配置（可辨识联合；v3 用于连线抄送 cc，旧版用于抄送节点）：指定成员（user）/ 指定角色（role，该角色下所有启用用户）/ 指定组织（dept，所选部门直属启用成员，不含子部门） */
export type CcConfig =
  { type: 'user'; userIds: number[] } | { type: 'role'; roleIds: number[] } | { type: 'dept'; deptIds: number[] };

/**
 * 审批人配置（可辨识联合）：指定成员（user）/ 指定角色（role，该角色下所有启用用户）/
 * 指定组织（dept，所选部门直属启用成员，不含子部门）/ 发起人部门负责人（deptLeader）/
 * 发起人自选（initiatorSelect，提交时选人；可选绑定当前表单的用户弹窗选择器字段，绑定后取提交时字段值为审批人）。
 */
export type ApproverConfig =
  | { type: 'user'; userIds: number[] }
  | { type: 'role'; roleIds: number[] }
  | { type: 'dept'; deptIds: number[] }
  | { type: 'deptLeader' }
  | { type: 'initiatorSelect'; initiatorField?: string };

/** 多人审批方式：or 或签（任一同意即通过，默认）/ and 会签（全部同意才通过） */
export type MultiMode = 'or' | 'and';

/** 条件逻辑分组：and 全部命中 / or 任一命中 */
export type ConditionLogic = 'and' | 'or';

/** 条件运算符（与视图筛选一致，15 种统一运算符） */
export type ConditionOperator = ViewFilterOperator;

/** 结构化条件规则：字段 + 运算符 + 值（between 为 [start, end]；in/notIn 为数组；isNull/notNull 为 null） */
export interface FlowConditionRule {
  field: string;
  operator: ConditionOperator;
  value: unknown;
}

export interface FlowCondition {
  logic: ConditionLogic;
  rules: FlowConditionRule[];
}

/** 流程节点（v3 DSL：仅开始 / 审批 / 结束） */
export interface FlowNode {
  id: string;
  type: FlowNodeType;
  name: string;
  x: number;
  y: number;
  /** 审批节点专属：审批人配置 */
  approver?: ApproverConfig;
  /** 审批节点专属：多人审批方式（缺省 or 或签） */
  multiMode?: MultiMode;
  /** 审批节点专属：审批备注开关旧字段（已迁至出线 button.commentEnabled；仅旧快照兼容） */
  commentEnabled?: boolean;
}

/** 连线审批按钮（v3 DSL：审批节点每条出线绑定的审批按钮；名称必填、节点内唯一，图标为 Element 图标名或 null） */
export interface FlowEdgeButton {
  name: string;
  icon?: string | null;
  /** 是否启用审批备注（缺省关；开启后点击该按钮先弹备注输入框，可留空跳过） */
  commentEnabled?: boolean;
}

/** 流程连线出入线锚点方向（画布四向；缺省表示旧定义按离对方节点最近的锚点回退） */
export type FlowAnchorDirection = 'top' | 'right' | 'bottom' | 'left';

/** 流程连线（v3 DSL：普通单向箭头；审批节点出线绑定审批按钮 button，可选抄送 cc 与画布颜色 color） */
export interface FlowEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  /** 出线锚点方向（可选；开始与审批节点四向均可；缺省按就近锚点回退） */
  sourceAnchor?: FlowAnchorDirection | null;
  /** 入线锚点方向（可选；结束节点只允许 left，开始与审批节点四向均可；缺省按就近锚点回退） */
  targetAnchor?: FlowAnchorDirection | null;
  /** 审批按钮（审批节点每条出线必填；开始节点出线可省略） */
  button?: FlowEdgeButton | null;
  /** 连线抄送（可空：指定成员或角色；沿该线流转时生成抄送记录、不阻塞） */
  cc?: CcConfig | null;
  /** 连线画布颜色（#RRGGBB，仅设计器画布生效；缺省使用主题色） */
  color?: string | null;
}

/** 流程定义 JSON DSL（v3：version = 3；旧定义原样返回，保存/提交会 400 提示按新模型重新设计） */
export interface FlowDefinition {
  version: number;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

/** 流程（绑定到表单的审批流程定义；formId 为唯一归属，null 表示已从表单解绑） */
export interface FlowItem {
  id: number;
  name: string;
  formId: number | null;
  formName: string | null;
  definition: FlowDefinition;
  /** 是否为旧流程定义（非 v3 DSL：含抄送/条件节点、退回线或旧按钮配置），打开需按新模型重新设计 */
  legacy: boolean;
  /** 旧流程定义重设计提示（非旧定义为 null） */
  legacyMessage: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 表单设置「绑定流程」候选项：全部未删除流程及当前归属表单 */
export interface FlowBindingItem {
  id: number;
  name: string;
  formId: number | null;
  formName: string | null;
}

/** 从表单上下文进入流程设计器时带入的表单信息（预置 formId，不再自行选表单） */
export interface FlowDesignerContext {
  formId: number;
  formName: string;
}

/** 流程保存入参 */
export interface FlowPayload {
  name: string;
  formId: number | null;
  definition: FlowDefinition;
}

/** 流程设计器候选项：未删除表单（含字段元数据，供条件分支配置） */
export interface FlowFormOption {
  id: number;
  name: string;
  fields: FormField[];
}

/** 流程设计器角色候选项 */
export interface FlowRoleOption {
  id: number;
  name: string;
}

/** 流程设计器候选项：表单（含字段）、启用用户、角色与部门树（审批按钮由连线定义，不再有独立按钮目录） */
export interface FlowDesignerOptions {
  forms: FlowFormOption[];
  users: FormUserOption[];
  roles: FlowRoleOption[];
  depts: BasicDeptTreeNode[];
}

/** 表单绑定的可用流程（表单运行时「提交审批」选择用；含发起人自选节点） */
export interface BoundFlowOption {
  id: number;
  name: string;
  initiatorSelectNodes: Array<{ nodeId: string; nodeName: string; initiatorField: string | null }>;
}

/** 流程实例状态：running 审批中 / approved 已通过 / rejected 已驳回（退回发起人）/ withdrawn 已撤回 */
export type FlowInstanceStatus = 'running' | 'approved' | 'rejected' | 'withdrawn';

/** 流程实例（我的待办/已办/我发起的/流程详情共用） */
export interface FlowInstanceItem {
  id: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  status: FlowInstanceStatus;
  currentNodeId: string | null;
  currentNodeName: string | null;
  initiatorId: number;
  initiatorName: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/**
 * 流程动作能力字段（#105 约定，Spec #102）：服务端按当前登录用户计算该用户可执行的流程动作，
 * 前端仅按能力字段渲染按钮（不再硬编码「发起人 + 审批中」等判断），服务端执行动作时再次校验。
 * 可扩展对象：后续任务级动作（#107 撤回审批、#108 撤回转交 / 退回转交人）将在此追加任务 id 列表字段。
 */
export interface FlowActionCapabilities {
  /** 发起人撤回流程实例：仅发起人、实例审批中、且当前停留节点尚无任何处理记录（同意 / 驳回 / 转交）时为 true */
  withdrawInstance: boolean;
  /**
   * 当前用户可「撤回审批」的任务 id 列表（#107）：仅动作本人、实例审批中且流程已停留在下一审批节点、
   * 下一节点尚无任何处理记录（含会签部分同意）、且该通过动作是最近一次流转时为该任务 id；
   * 「我发起的」列表项仅涉及发起人动作，恒为空数组。
   */
  withdrawApproveTaskIds: number[];
  /** 可撤回转交的任务 id 列表（#108；被转交人尚未处理、当前用户为直接转交人；仅流程详情返回，无则为空数组） */
  transferRevokeTaskIds?: number[];
  /** 可退回转交人的任务 id 列表（#108；当前用户为被转交人且尚未处理；仅流程详情返回，无则为空数组） */
  transferReturnTaskIds?: number[];
}

/** 「我发起的」列表项：流程实例 + 当前用户（发起人）可执行的流程动作能力 */
export interface FlowStartedItem extends FlowInstanceItem {
  capabilities: FlowActionCapabilities;
}

/** 我的待办条目 */
export interface FlowTodoItem {
  taskId: number;
  instanceId: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  nodeId: string;
  nodeName: string;
  initiatorId: number;
  initiatorName: string | null;
  startedAt: string | null;
}

/** 我的已办条目 */
export interface FlowDoneItem {
  taskId: number;
  instanceId: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  nodeId: string;
  nodeName: string;
  action: string;
  comment: string | null;
  operatorId: number;
  completedAt: string | null;
}

/** 抄送我的条目（流程到达抄送节点时抄送给当前用户的记录） */
export interface FlowCcItem {
  id: number;
  instanceId: number;
  flowId: number;
  flowName: string;
  formId: number;
  formName: string;
  recordId: number;
  recordTitle: string;
  nodeId: string;
  nodeName: string;
  initiatorId: number;
  initiatorName: string | null;
  startedAt: string | null;
  createdAt: string | null;
}

/** 工作台「草稿」页签条目：当前用户创建、所属表单绑定流程且 flow_status=none 的业务记录 */
export interface FlowDraftItem {
  recordId: number;
  formId: number;
  formName: string;
  recordTitle: string;
  createdAt: string | null;
  updatedAt: string | null;
  /** 继续保存/提交审批可用的入口菜单 id（后端按当前用户可用菜单与按钮权限解析；无则为 null） */
  permissionMenuId: number | null;
  submitMenuId: number | null;
}

/** 审批历史条目（驳回记录 targetNode*，转交记录 targetUser*；round 为所属节点的到达轮次） */
export interface FlowHistoryItem {
  id: number;
  nodeId: string;
  nodeName: string;
  round: number;
  operatorId: number;
  operatorName: string | null;
  action: string;
  comment: string | null;
  targetNodeId?: string | null;
  targetNodeName?: string | null;
  targetUserId?: number | null;
  targetUserName?: string | null;
  /** 所点审批/退回按钮（按钮目录 id、权限码与名称快照） */
  buttonId?: number | null;
  buttonCode?: string | null;
  buttonLabel?: string | null;
  createdAt: string | null;
}

/** 流程详情中的任务处理状态：pending 待处理 / approved 已同意 / rejected 已驳回 / transferred 已转交 / cancelled 已取消 */
export interface FlowTaskItem {
  id: number;
  nodeId: string;
  nodeName: string;
  /** 所属节点的到达轮次 */
  round: number;
  assigneeId: number;
  assigneeName: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'transferred' | 'cancelled';
  comment: string | null;
  completedAt: string | null;
}

/** 轮次聚合中的成员任务（该轮某位审批人的待办及处理结果） */
export interface FlowRoundMember {
  taskId: number;
  assigneeId: number;
  assigneeName: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'transferred' | 'cancelled';
  comment: string | null;
  completedAt: string | null;
}

/** 轮次聚合中的动作记录（审批历史） */
export interface FlowRoundRecord {
  id: number;
  operatorId: number;
  operatorName: string | null;
  action: string;
  comment: string | null;
  targetNodeId: string | null;
  targetNodeName: string | null;
  targetUserId: number | null;
  targetUserName: string | null;
  buttonLabel: string | null;
  createdAt: string | null;
}

/**
 * 后端聚合的轮次视图：同一审批节点在实例内每被到达一次为一轮（按节点 + 轮次）。
 * 含该轮人员任务状态与时间、该轮动作记录、是否流程回退及目标节点、结束时间（进行中当前轮 endedAt 为 null）。
 */
export interface FlowRoundItem {
  nodeId: string;
  nodeName: string;
  round: number;
  multiMode: 'or' | 'and' | null;
  members: FlowRoundMember[];
  records: FlowRoundRecord[];
  isReturn: boolean;
  targetNodeId: string | null;
  targetNodeName: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

/** 当前节点驳回时可选的目标节点（更早的审批节点或开始节点；默认目标排在最前） */
export interface FlowRejectTarget {
  nodeId: string;
  nodeName: string;
}

/** 流程进度节点：done 已完成 / current 当前审批中 / pending 未开始 */
export interface FlowProgressItem {
  nodeId: string;
  nodeName: string;
  /** v3 为 start / approval / end；旧版在途实例快照可能含 cc / condition */
  nodeType: FlowNodeType | LegacyFlowNodeType;
  status: 'done' | 'current' | 'pending';
  /** 审批节点的多人审批方式（any 或签 / all 会签）；非审批节点为 null */
  multiMode?: MultiMode | null;
}

/**
 * 待办详情中的审批按钮：
 * - v3 实例：当前审批节点全部出线快照（按钮名称/图标/目标节点；指向开始节点即退回发起人，指向更早审批节点即回到该节点，指向结束节点即通过）；
 * - 旧版在途实例：普通出线绑定的按钮目录按钮（兼容）。
 */
export interface FlowActionButton {
  edgeId: string;
  targetNodeId: string;
  targetNodeName: string;
  /** 目标节点类型：approval 回到/进入审批节点、end 通过完成、start 退回发起人 */
  targetNodeType: FlowNodeType;
  buttonId: number | null;
  code: string | null;
  /** 按钮名称（v3 为连线按钮名称；旧版为解析后的按钮名称） */
  name: string;
  label: string;
  icon: string;
  visible: boolean;
  /** 该按钮是否启用审批备注（v3 出线按钮级开关；旧版在途快照回退节点级开关） */
  commentEnabled?: boolean;
}

/** 待办详情中的退回按钮（旧版在途实例退回线绑定的按钮；v3 实例为空数组，驳回即普通出线按钮） */
export interface FlowRejectButton {
  edgeId: string | null;
  targetNodeId: string;
  targetNodeName: string;
  buttonId: number | null;
  code: string;
  label: string;
  icon: string;
  visible: boolean;
}

/**
 * 审批记录步骤条的节点预览：按主路径节点给出出线分支数与未来节点审批人预解析（只读）。
 * 预解析按流程定义进行；解析失败只给 unresolvedReason 说明文案。
 */
export interface FlowNodePreview {
  nodeId: string;
  /** 该节点出线条数（>1 即多分支，标注「按审批结果流转」；只预览主路径） */
  outEdgeCount: number;
  /** 主路径下一节点（该节点第一条出线的目标） */
  nextNodeId: string | null;
  nextNodeName: string | null;
  /** 审批人来源类型；非审批节点与已完成节点为 null */
  approverSource: 'user' | 'role' | 'dept' | 'deptLeader' | 'initiatorSelect' | null;
  /** 来源名称（角色名；其余来源为空数组） */
  sourceNames: string[];
  /** 预解析出的审批人名单（未来节点；无法解析时为空数组） */
  approvers: Array<{ userId: number; name: string }>;
  /** 无法预解析时的说明（如「提交时指定」）；可解析为 null */
  unresolvedReason: string | null;
}

/** 流程详情：实例 + 业务记录（只读）+ 字段元数据 + 进度 + 审批历史 + 任务处理状态 + 驳回目标 + 按钮组 */
export interface FlowDetail {
  instance: FlowInstanceItem;
  record: FormRecordItem | null;
  fields: FormField[];
  progress: FlowProgressItem[];
  history: FlowHistoryItem[];
  tasks: FlowTaskItem[];
  /** 按节点 + 轮次聚合的轮次视图（按进入时间升序；进行中的当前轮 endedAt 为 null） */
  rounds: FlowRoundItem[];
  /** 当前节点驳回时可选的目标（默认目标在前；无退回线时仅有上一审批节点或开始节点） */
  rejectTargets: FlowRejectTarget[];
  /** 当前审批节点的审批按钮组（多条出线人工分支各绑定按钮；单出线为默认「同意」） */
  actionButtons: FlowActionButton[];
  /** 当前审批节点的退回按钮组（退回线各绑定按钮；无退回线为默认「驳回」） */
  rejectButtons: FlowRejectButton[];
  /** 当前审批动作是否启用审批备注（v3 按出线按钮聚合；转交等非出线动作沿用；无当前审批节点为 false） */
  commentEnabled: boolean;
  /** 审批记录步骤条用的节点预览（旧版在途实例为空数组） */
  nodePreviews: FlowNodePreview[];
  /** 当前登录用户可执行的流程动作能力（发起人撤回等；服务端按当前用户计算，前端据此渲染按钮） */
  capabilities: FlowActionCapabilities;
}

/**
 * 图表组件类型（#37 扩展）：聚合类 metric/bar/line/pie/area/stripe/funnel/gauge/radar/scatter、
 * 数据卡片 card、静态类 custom（原始 ECharts option）/ mermaid（Mermaid 源码）。
 */
export type DashboardChartType =
  | 'metric'
  | 'bar'
  | 'line'
  | 'pie'
  | 'area'
  | 'stripe'
  | 'funnel'
  | 'gauge'
  | 'radar'
  | 'scatter'
  | 'custom'
  | 'card'
  | 'mermaid';

/** 图表指标聚合方式：计数 / 求和 / 平均值 / 最大值 / 最小值 */
export type DashboardMetricAgg = 'count' | 'sum' | 'avg' | 'max' | 'min';

/** 图表在网格画布（12 列）中的位置与尺寸 */
export interface DashboardChartLayout {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 图表指标：count 无字段（field 为 null）；sum/avg/max/min 需指定数值字段 */
export interface DashboardChartMetric {
  agg: DashboardMetricAgg;
  field: string | null;
}

/** 图表样式配置（ECharts 数据驱动图表可选） */
export interface DashboardChartStyle {
  showLegend: boolean;
  showLabel: boolean;
  smooth: boolean;
  doughnut: boolean;
}

/** 仪表盘范围（仅 gauge；max 必须大于 min） */
export interface DashboardGaugeConfig {
  min: number;
  max: number;
}

/** 雷达图上限（仅 radar；max 为 null 时按数据自适应） */
export interface DashboardRadarConfig {
  max: number | null;
}

/** 数据卡片单个指标：独立聚合 + 可选分组维度（趋势/对比） + 筛选 */
export interface DashboardCardMetric {
  label: string;
  agg: DashboardMetricAgg;
  field: string | null;
  dimension: string | null;
  filters: ViewFilter[];
}

/** 数据卡片配置：说明/图标/单位 + 1-4 个指标（同一数据源表单） */
export interface DashboardCardConfig {
  description: string;
  icon: string;
  unit: string;
  metrics: DashboardCardMetric[];
}

/** 自定义图表可选排序（字段须在数据源字段白名单内，方向 asc|desc） */
export interface DashboardCustomSort {
  field: string;
  order: 'asc' | 'desc';
}

/**
 * 自定义图表配置（#65）：option 为原始 ECharts option（可含 `${变量名}` 占位符）；
 * variables 为变量区（白名单函数表达式，服务端求值不执行任意 JS）；
 * 绑定数据源表单时 fields 为勾选的数据源字段白名单，可选 sort 排序与 limit 条数上限（1-1000，缺省 1000）。
 */
export interface DashboardCustomConfig {
  option: Record<string, unknown>;
  variables?: Record<string, unknown>;
  fields?: string[];
  sort?: DashboardCustomSort;
  limit?: number;
}

/** Mermaid 图表种类（9 种，与共享适配器一致） */
export type DashboardMermaidDiagramType =
  | 'flowDiagram'
  | 'sequenceDiagram'
  | 'classDiagram'
  | 'stateDiagram'
  | 'quadrantDiagram'
  | 'mindmapDiagram'
  | 'timelineDiagram'
  | 'packetDiagram'
  | 'kanbanDiagram';

export type DashboardMermaidTheme = 'auto' | 'default' | 'dark' | 'forest' | 'neutral' | 'base';

/** Mermaid 图表配置：种类 + 源码 + 主题 + 初始化配置（安全关键键由服务端剔除） */
export interface DashboardMermaidConfig {
  diagramType: DashboardMermaidDiagramType;
  source: string;
  theme: DashboardMermaidTheme;
  config: Record<string, unknown>;
}

/** 图表配置（数据源为单个表单；静态图表 formId/dimension/metric 为 null） */
export interface DashboardChart {
  id: string;
  type: DashboardChartType;
  title: string;
  layout: DashboardChartLayout;
  formId: number | null;
  /** 维度字段（group by）；指标卡/仪表盘/卡片/静态图表为 null，其余聚合图表必填 */
  dimension: string | null;
  metric: DashboardChartMetric | null;
  /** 结构化筛选条件（多条件 AND，运算符与视图筛选一致） */
  filters: ViewFilter[];
  style?: DashboardChartStyle;
  gauge?: DashboardGaugeConfig;
  radar?: DashboardRadarConfig;
  /** 散点图 X 轴第二指标（仅 scatter） */
  xMetric?: DashboardChartMetric;
  card?: DashboardCardConfig;
  custom?: DashboardCustomConfig;
  mermaid?: DashboardMermaidConfig;
}

/** 看板（GLOSSARY: 由图表组件组成的只读统计展示，由独立的看板设计模块维护） */
export interface DashboardItem {
  id: number;
  name: string;
  charts: DashboardChart[];
  createdAt: string | null;
  updatedAt: string | null;
}

/** 看板保存入参 */
export interface DashboardPayload {
  name: string;
  charts: DashboardChart[];
}

/** 图表预览入参（单个图表的数据源配置 + 类型专属配置） */
export interface DashboardChartPreviewPayload {
  type: DashboardChartType;
  formId: number | null;
  dimension: string | null;
  metric: DashboardChartMetric | null;
  filters: ViewFilter[];
  style?: DashboardChartStyle;
  gauge?: DashboardGaugeConfig;
  radar?: DashboardRadarConfig;
  xMetric?: DashboardChartMetric;
  card?: DashboardCardConfig;
  custom?: DashboardCustomConfig;
  mermaid?: DashboardMermaidConfig;
}

/** 图表分组行：散点图额外带 x（第二指标 X 值） */
export interface DashboardChartRow {
  label: string;
  value: number | null;
  x?: number | null;
}

/** 数据卡片单个指标的计算结果 */
export interface DashboardCardMetricData {
  label: string;
  value: number | null;
  rows: DashboardChartRow[];
}

/** 自定义图表原始行：`{ 字段: 值 }`（仅含数据源字段白名单列） */
export type DashboardRawRow = Record<string, unknown>;

/**
 * 单个图表的聚合结果：无维度（指标卡/仪表盘）时 value 为单值、rows 为空；有维度时 value 为 null、rows 为分组行；
 * 数据卡片额外带 card.metrics；静态图表（mermaid 及未绑定数据源/变量的 custom）返回空结果；
 * 自定义图表绑定数据源或定义变量时：rows 为原始行数组、count 为筛选匹配总数、option 为服务端求值后的 ECharts option。
 */
export interface DashboardChartData {
  chartId: string;
  type: DashboardChartType;
  value: number | null;
  rows: DashboardChartRow[] | DashboardRawRow[];
  count?: number;
  option?: Record<string, unknown>;
  card?: { metrics: DashboardCardMetricData[] };
}

/** 看板聚合数据：按图表顺序返回 */
export interface DashboardDataResult {
  charts: DashboardChartData[];
}

/** 看板设计器候选项：未删除表单及其字段元数据 */
export interface DashboardFormOption {
  id: number;
  name: string;
  fields: FormField[];
}

/** 看板候选项（菜单管理选择目标看板） */
export interface DashboardOption {
  id: number;
  name: string;
}

/** 个人中心资料（仅当前登录用户本人；含所属部门名称与是否内置超管，不含密码哈希） */
export interface ProfileInfo {
  id: number;
  username: string;
  name: string;
  phone: string | null;
  email: string | null;
  /** 身份证号（18 位国标格式，选填）；未设置时为 null */
  idCard: string | null;
  deptId: number | null;
  deptName: string | null;
  /** 所属部门 id 集合（主部门在前） */
  deptIds: number[];
  /** 主部门 id */
  primaryDeptId: number | null;
  /** 所属部门名称集合（与 deptIds 顺序一致，主部门在前） */
  deptNames: string[];
  isSuperAdmin: boolean;
  /** 头像免登录直链（/files/<uuid>）；未设置头像时为 null（默认首字母头像） */
  avatarUrl: string | null;
}

/** 个人中心修改资料入参（姓名/手机/邮箱/身份证号；账号与部门不可自行修改） */
export interface ProfilePayload {
  name: string;
  phone: string;
  email: string;
  idCard: string;
}

/** 个人中心修改密码入参（需提供原密码；新密码 6-64 个字符） */
export interface ChangePasswordPayload {
  oldPassword: string;
  newPassword: string;
}

/** 界面主题：dark = 深色「玄岩」（默认）/ light = 浅色 */
export type ThemeMode = 'dark' | 'light';

/** 桌面图标排序方式：default（菜单排序值）/ custom（手动拖拽）/ name（名称）/ type（内容类型） */
export type DesktopSortBy = 'default' | 'custom' | 'name' | 'type';

/** 桌面图标显示方式：large（大图标）/ small（小图标） */
export type DesktopViewMode = 'large' | 'small';

/** 桌面分组（GLOSSARY: 桌面分组）：用户个人分组，只影响本人桌面，不改变菜单与权限 */
export interface DesktopGroup {
  /** 分组标识（用户设置内唯一） */
  id: string;
  name: string;
  /** 图标（按 iconType：文字/emoji、Element 图标名或文件域图片直链） */
  icon: string;
  iconType: MenuIconType;
  /** 排序值（默认排序按排序值升序；与菜单一起参与名称/类型排序） */
  sort: number;
  /** 所属应用（菜单 id 列表，按组内顺序；一个应用只属于一个分组） */
  menuIds: number[];
}

/** 桌面偏好（桌面图标排序与显示方式、个人分组、手动排序 key 顺序） */
export interface DesktopPrefs {
  sortBy: DesktopSortBy;
  viewMode: DesktopViewMode;
  groups: DesktopGroup[];
  customOrder: string[];
}

/** 用户偏好设置（设置页与服务端 /api/settings；未设置过的字段返回默认值） */
export interface UserSettings {
  theme: ThemeMode;
  desktopPrefs: DesktopPrefs;
  todoWidgetEnabled: boolean;
}

/** 更新用户偏好入参（部分更新：仅提交需要修改的字段） */
export interface UserSettingsPayload {
  theme?: ThemeMode;
  desktopPrefs?: Partial<DesktopPrefs>;
  todoWidgetEnabled?: boolean;
}

/** 文件来源：system（头像/菜单图标等系统上传）/ business（业务表单上传）/ file（文件管理内上传） */
export type FileSource = 'system' | 'business' | 'file';

/** 文件（文件管理列表项 / 上传结果；url 为免登录直链 /files/<uuid>，前端拼接 origin 复制完整地址；folderId 为 null 表示根目录） */
export interface FileItem {
  id: number;
  name: string;
  key: string;
  url: string;
  size: number;
  mime: string;
  folderId: number | null;
  folderName: string;
  folderPath: string[];
  source: FileSource;
  uploaderId: number | null;
  uploaderName: string | null;
  createdAt: string | null;
}

/** 文件夹种类：system / business 为只读归档目录，user 为用户自建文件夹 */
export type FileFolderKind = 'system' | 'business' | 'user';

/** 文件夹项（新建/重命名/移动返回） */
export interface FileFolderItem {
  id: number;
  name: string;
  parentId: number | null;
  kind: FileFolderKind;
  sort: number;
  readonly: boolean;
}

/** 文件夹树节点 */
export interface FileFolderNode extends FileFolderItem {
  children: FileFolderNode[];
}

/** 回收站数据页签条目：当前账号删除的一条表单业务记录（含草稿记录） */
export interface RecycleRecordItem {
  formId: number;
  formName: string;
  recordId: number;
  /** 记录标识（按表单标题推导规则：首字段文本/选项/数字日期/流水号，缺省「记录 #<id>」） */
  recordTitle: string;
  /** 应用名：引用该表单的菜单名（按菜单 id 升序；无菜单引用时为空数组，界面显示「—」） */
  appNames: string[];
  deletedBy: number | null;
  /** 删除人姓名（缺失时为 null，界面显示「—」） */
  deletedByName: string | null;
  deletedAt: string | null;
}

/** 回收站文件页签条目：一个被删除的文件（内置应用数据，所有拥有回收站菜单权限的用户可见） */
export interface RecycleFileItem {
  id: number;
  name: string;
  size: number;
  mime: string;
  /** 原文件夹仍存在（未软删）时为原文件夹 id；原文件夹已删除（恢复时回到根目录）时为 null */
  folderId: number | null;
  folderName: string;
  /** 原文件夹路径（从根到所在文件夹）；原文件夹已删除时为空数组 */
  folderPath: string[];
  deletedBy: number | null;
  deletedByName: string | null;
  deletedAt: string | null;
}

/** 回收站「内置应用」页签实体类型 */
export type RecycleBuiltinEntityType =
  'user' | 'role' | 'dept' | 'menu' | 'form' | 'view' | 'flow' | 'dashboard' | 'folder';

/** 回收站「内置应用」页签条目：内置应用删除的实体 */
export interface RecycleBuiltinItem {
  type: RecycleBuiltinEntityType;
  /** 所属应用（内置应用名） */
  appName: string;
  /** 类型（用户/角色/部门/菜单/表单/视图/流程/看板/文件夹） */
  typeName: string;
  id: number;
  /** 名称：用户为「姓名（账号）」，其余为实体名称 */
  name: string;
  deletedBy: number | null;
  deletedByName: string | null;
  deletedAt: string | null;
}

/** 回收站全部恢复结果（恢复条数） */
export interface RecycleRestoreResult {
  restored: number;
}

/** 回收站全部彻底删除结果（彻底删除条数） */
export interface RecyclePurgeResult {
  purged: number;
}
