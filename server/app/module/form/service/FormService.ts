import { AccessLevel, Inject, SingletonProto } from 'egg';
import { ApiError } from '../../../lib/api_response.ts';
import {
  CUSTOM_BUTTON_KEY_PATTERN,
  isInlineCustomButtonCode,
  uniqueCustomButtonKey,
} from '../../../lib/button_codes.ts';
import { isDuplicateKeyError } from '../../../lib/db_errors.ts';
import { readJsonArray } from '../../../lib/json.ts';
import { paginate, parseBatchDeleteIds, type ListPage, type ListQuery } from '../../../lib/list_query.ts';
import { rawQuery } from '../../../lib/raw_query.ts';
import { parseButtonEvents, wrapLegacyScriptAsClickEvent } from '../../../lib/script.ts';
import { parseTableSort, sortTableItems, type TableSortInput } from '../../../lib/table_sort.ts';
import { isPlainObject, requireObject } from '../../../lib/validation.ts';
import { normalizeValueByOperator, operatorsForFieldType } from '../../../lib/condition_value.ts';
import { SysButton } from '../../button/model/SysButton.ts';
import { SysMenu } from '../../menu/model/SysMenu.ts';
import {
  CARRY_TARGET_TYPES,
  DEFAULT_TABLE_PREFIX,
  FORM_BUTTON_POSITIONS,
  FORM_BUTTON_STYLES,
  buildCreateTableSql,
  columnTypeForField,
  defaultFormSettings,
  defaultLayout,
  isFormStandardButtonAction,
  normalizeFields,
  normalizeFormSettings,
  normalizeLayout,
  parseBooleanFlag,
  parseFormId,
  parseFormName,
  parseTableName,
  quoteIdentifier,
  type FormButtonConfig,
  type FormButtonPosition,
  type FormButtonStyle,
  type FormField,
  type FormLayoutNode,
  type FormSettings,
} from '../lib/schema.ts';
import {
  collectFormInlineButtons,
  collectRuleInlineButtonKeys,
  convertLegacyRuleButtons,
  syncFormInlineButtonConfigs,
} from '../lib/form-buttons.ts';
import {
  convertSchemaToRule,
  deriveSchemaFromRule,
  normalizeFormOption,
  normalizeRuleBundle,
  type FormRuleBundle,
  type FormRuleNode,
  type FormRuleOption,
} from '../lib/rule.ts';
import { analyzeFormulaFields } from '../lib/formula.ts';
import { formatDateTime } from '../lib/time.ts';
import { FormDef } from '../model/FormDef.ts';
import { SerialService } from './SerialService.ts';

export interface FormItem {
  id: number;
  name: string;
  tableName: string;
  fields: FormField[];
  layout: FormLayoutNode[];
  /** 规范化 form-create rule JSON（新契约，旧表单读取时自动转换） */
  rule: FormRuleNode[];
  /** 表单级 form-create option（安全 JSON 配置，默认 {}） */
  option: FormRuleOption;
  /** 启用草稿开关：绑定流程的表单新建时先保存草稿（新建表单默认开启） */
  draftEnabled: boolean;
  /** 表单按钮配置（未配置时返回默认配置：提交/保存/保存草稿） */
  buttons: FormButtonConfig[];
  /** 表单级配置（标签位置/宽度、尺寸、必填星号、提交/重置按钮、表单事件） */
  settings: FormSettings;
  /**
   * 指向该表单的表单菜单 id（按 id 升序；仅详情接口返回）：
   * 表单内联自定义按钮配置（ownerType=form）的有效权限码 `menu:<menuId>:custom:<按钮键>` 按这些菜单解析，
   * 运行时据此判断按钮显隐（视图入口打开表单时窗口菜单是视图菜单，不能直接当按钮权限上下文）。
   */
  formMenuIds?: number[];
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * 表单定义服务：表单定义 CRUD、字段/布局元数据校验与受控 DDL（新表单 CREATE TABLE）。
 * 删除表单仅软删元数据，永不 DROP 业务表（ADR-0002）；字段新增/修改类型属于 #9 字段演进。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class FormService {
  @Inject()
  private readonly FormDef: typeof FormDef;

  @Inject()
  private readonly serialService: SerialService;

  /**
   * 表单设计列表（统一分页形状，排除已软删，默认 createdAt 倒序最新在前）：
   * `keyword` 按名称/业务表名模糊搜索（忽略大小写与首尾空白）；支持白名单列排序，排序后再分页；
   * 未传分页参数按默认分页返回。
   */
  async listForms(query: ListQuery, sortInput: TableSortInput = {}): Promise<ListPage<FormItem>> {
    const sort = parseTableSort(sortInput, {
      fields: {
        id: '`form_def`.`id`',
        name: '`form_def`.`name`',
        tableName: '`form_def`.`table_name`',
        createdAt: '`form_def`.`created_at`',
        updatedAt: '`form_def`.`updated_at`',
      },
      tiebreakers: ['`form_def`.`id`'],
    });
    const keyword = query.keyword.toLowerCase();
    const forms = (await this.listAllForms()).filter(
      (form) => !keyword || form.name.toLowerCase().includes(keyword) || form.tableName.toLowerCase().includes(keyword),
    );
    const sorted = sortTableItems(forms, sort, {
      id: (form) => form.id,
      name: (form) => form.name,
      tableName: (form) => form.tableName,
      createdAt: (form) => form.createdAt,
      updatedAt: (form) => form.updatedAt,
    });
    return paginate(sorted, query);
  }

  /** 全部未软删表单（按 id 升序；供跨模块候选项与表单设计器关联目标使用） */
  async listAllForms(): Promise<FormItem[]> {
    const forms = await this.FormDef.find().order('id', 'asc');
    const defaultButtons = await this.loadDefaultButtons();
    return forms.filter((form) => !form.isDeleted).map((form) => this.toFormItem(form, defaultButtons));
  }

  /** 表单候选项：未删除表单的 id 与名称（按 id 升序） */
  async listFormOptions(): Promise<Array<{ id: number; name: string }>> {
    const forms = await this.listAllForms();
    return forms.map((form) => ({ id: form.id, name: form.name }));
  }

  /** 表单定义详情（已软删视为不存在）；附带指向该表单的表单菜单 id（表单内联按钮授权上下文） */
  async getForm(rawId: unknown): Promise<FormItem> {
    return this.toFormDetail(await this.getActiveForm(rawId));
  }

  /** 由已取到的定义模型组装详情（默认按钮 + 指向该表单的表单菜单 id）：普通详情与含软删的读取入口共用 */
  async toFormDetail(form: FormDef): Promise<FormItem> {
    const item = this.toFormItem(form, await this.loadDefaultButtons());
    return { ...item, formMenuIds: await this.loadFormMenuIds(Number(form.id)) };
  }

  /** 指向该表单的表单菜单 id（contentType=form 且 target 为该表单 id，按 id 升序） */
  private async loadFormMenuIds(formId: number): Promise<number[]> {
    const menus = await SysMenu.find();
    return menus
      .filter(
        (menu) =>
          !menu.isDeleted &&
          menu.contentType === 'form' &&
          menu.target !== null &&
          menu.target !== undefined &&
          Number(menu.target) === formId,
      )
      .map((menu) => Number(menu.id))
      .sort((a, b) => a - b);
  }

  /**
   * 保存表单：校验并规范化字段元数据与布局（或规范化 rule JSON 并派生字段/布局）→ 落库元数据 → 创建业务表
   * （默认 lc_form_<id> 或手填表名）。传入 rule 时以 rule 为准；仅传 fields/layout 时兼容旧保存路径并派生 rule。
   */
  async createForm(input: unknown): Promise<FormItem> {
    const payload = requireObject(input);
    const name = parseFormName(payload.name);

    let customTableName: string | null = null;
    if (payload.tableName !== undefined && payload.tableName !== null && payload.tableName !== '') {
      customTableName = parseTableName(payload.tableName);
      await this.ensureTableNameAvailable(customTableName);
    }

    const buttonIds = await this.loadButtonIds();
    const reservedKeys = new Set<string>(this.rawButtonInlineKeys(payload.buttons));
    let fields: FormField[];
    let layout: FormLayoutNode[];
    let ruleBundle: FormRuleBundle;
    if (payload.rule !== undefined) {
      // rule 为准：规范化 → 旧按钮目录引用收口（标准动作/内联自定义按钮）→ 派生字段/布局
      const normalized = normalizeRuleBundle(payload.rule, payload.option);
      for (const key of collectRuleInlineButtonKeys(normalized.rule)) {
        reservedKeys.add(key);
      }
      convertLegacyRuleButtons(normalized.rule, await this.loadButtonCatalog(), reservedKeys);
      const derived = deriveSchemaFromRule(normalized.rule, buttonIds);
      fields = derived.fields;
      layout = derived.layout;
      ruleBundle = { rule: normalized.rule, option: normalized.option };
    } else {
      fields = normalizeFields(payload.fields);
      layout =
        payload.layout === undefined || payload.layout === null
          ? defaultLayout(fields)
          : normalizeLayout(payload.layout, fields, buttonIds);
      ruleBundle = { rule: convertSchemaToRule(fields, layout), option: normalizeFormOption(payload.option) };
    }
    await this.assertRelationTargets(fields);
    this.assertCarryOverTargets(fields);
    this.assertFieldControls(fields);
    this.assertFormFormulaReferences(fields);
    await this.ensureSerialCounter(fields);
    const draftEnabled = parseBooleanFlag(payload.draftEnabled, '启用草稿') ?? true;
    const buttons = await this.parseFormButtons(payload.buttons, reservedKeys);
    const inlineEntries = collectFormInlineButtons(
      (buttons ?? []) as unknown as Array<Record<string, unknown>>,
      ruleBundle.rule,
    );
    const settings = normalizeFormSettings(payload.settings);

    // 默认表名依赖自增 id：先以临时唯一表名占位落库，拿到 id 后换成最终表名
    const placeholderTableName = `lc_new_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    let created: FormDef;
    try {
      created = await this.FormDef.create({
        name,
        tableName: placeholderTableName,
        fields,
        layout,
        rule: ruleBundle,
        draftEnabled,
        buttons,
        settings,
        isDeleted: false,
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new ApiError(400, `表名「${customTableName ?? ''}」已存在`);
      }
      throw error;
    }
    const id = Number(created.id);
    const tableName = customTableName ?? `${DEFAULT_TABLE_PREFIX}${id}`;

    try {
      if (!customTableName) {
        await this.ensureTableNameAvailable(tableName);
      }
      await this.FormDef.update({ id }, { tableName });
      await this.FormDef.query(buildCreateTableSql(tableName, fields));
      await syncFormInlineButtonConfigs(id, inlineEntries);
    } catch (error) {
      // 建表失败：回滚刚创建的表单定义元数据（不留下无物理表的半成品表单）
      await this.FormDef.remove({ id }, true).catch(() => undefined);
      if (error instanceof ApiError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new ApiError(400, `建表失败：${message}`);
    }

    return this.getForm(id);
  }

  /**
   * 编辑表单（受控演进，ADR-0002）：可修改名称、布局与字段属性，新增字段（ADD COLUMN）、
   * 修改字段类型（MODIFY COLUMN）、隐藏/停用字段；不允许删除字段列（只能隐藏/停用），表名不可修改。
   * 先执行物理表变更，成功后才落库字段元数据；失败则字段定义与物理列保持原状。
   */
  async updateForm(rawId: unknown, input: unknown): Promise<FormItem> {
    const form = await this.getActiveForm(rawId);
    const payload = requireObject(input);
    const changes: {
      name?: string;
      fields?: FormField[];
      layout?: FormLayoutNode[];
      rule?: FormRuleBundle;
      draftEnabled?: boolean;
      buttons?: FormButtonConfig[] | null;
      settings?: FormSettings;
    } = {};

    if ('name' in payload) {
      changes.name = parseFormName(payload.name);
    }
    const draftEnabled = parseBooleanFlag(payload.draftEnabled, '启用草稿');
    if (draftEnabled !== null) {
      changes.draftEnabled = draftEnabled;
    }
    const buttonsProvided = 'buttons' in payload;
    const rawButtons = payload.buttons;
    if ('settings' in payload) {
      changes.settings = normalizeFormSettings(payload.settings, this.readSettings(form));
    }
    if ('tableName' in payload && payload.tableName !== undefined && payload.tableName !== null) {
      if (String(payload.tableName).trim() !== form.tableName) {
        throw new ApiError(400, '表名不可修改');
      }
    }

    const existingFields = this.readFields(form);
    const existingLayout = this.readLayout(form);
    const existingBundle = this.readRuleBundle(form);
    const optionInput = 'option' in payload ? payload.option : undefined;
    let fields = existingFields;
    let layout = existingLayout;
    let fieldsChanged = false;
    let layoutChanged = false;
    const reservedKeys = new Set<string>(this.rawButtonInlineKeys(rawButtons));

    if ('rule' in payload && payload.rule !== undefined) {
      // rule 为准：规范化 → 旧按钮目录引用收口（标准动作/内联自定义按钮）→ 派生字段/布局 → 受控演进校验（不删列、可加列/改类型/隐藏）
      const buttonIds = await this.loadButtonIds();
      const normalized = normalizeRuleBundle(payload.rule, payload.option);
      for (const key of collectRuleInlineButtonKeys(normalized.rule)) {
        reservedKeys.add(key);
      }
      convertLegacyRuleButtons(normalized.rule, await this.loadButtonCatalog(), reservedKeys);
      const derived = deriveSchemaFromRule(normalized.rule, buttonIds);
      const nextFields = derived.fields;
      const nextLayout = derived.layout;
      this.assertNoFieldRemoved(existingFields, nextFields);
      await this.assertRelationTargets(nextFields);
      this.assertCarryOverTargets(nextFields);
      this.assertFieldControls(nextFields);
      this.assertFormFormulaReferences(nextFields, existingFields);
      await this.ensureSerialCounter(nextFields);
      fields = nextFields;
      fieldsChanged = true;
      changes.fields = nextFields;
      changes.layout = nextLayout;
      const option = normalized.optionProvided ? normalized.option : (existingBundle?.option ?? {});
      changes.rule = { rule: normalized.rule, option };
    } else {
      if ('fields' in payload) {
        const normalized = normalizeFields(payload.fields);
        this.assertNoFieldRemoved(existingFields, normalized);
        await this.assertRelationTargets(normalized);
        this.assertCarryOverTargets(normalized);
        this.assertFieldControls(normalized);
        this.assertFormFormulaReferences(normalized, existingFields);
        await this.ensureSerialCounter(normalized);
        fields = normalized;
        fieldsChanged = true;
        changes.fields = normalized;
      }

      if ('layout' in payload) {
        layout =
          payload.layout === undefined || payload.layout === null
            ? defaultLayout(fields)
            : normalizeLayout(payload.layout, fields, await this.loadButtonIds());
        layoutChanged = true;
        changes.layout = layout;
      } else if (fieldsChanged) {
        // 未显式提供布局时，既有布局必须仍完整引用全部字段（新增字段须同步调整布局）
        normalizeLayout(existingLayout, fields, await this.loadButtonIds());
      }

      if (fieldsChanged || layoutChanged) {
        const option = optionInput !== undefined ? normalizeFormOption(optionInput) : (existingBundle?.option ?? {});
        changes.rule = { rule: convertSchemaToRule(fields, layout), option };
      } else if (optionInput !== undefined) {
        const currentRule = existingBundle?.rule ?? convertSchemaToRule(existingFields, existingLayout);
        changes.rule = { rule: currentRule, option: normalizeFormOption(optionInput) };
      }
    }

    const finalRule = changes.rule?.rule ?? existingBundle?.rule ?? convertSchemaToRule(fields, layout);
    for (const key of collectRuleInlineButtonKeys(finalRule)) {
      reservedKeys.add(key);
    }
    if (buttonsProvided) {
      changes.buttons = await this.parseFormButtons(rawButtons, reservedKeys);
    }
    const finalButtons = buttonsProvided
      ? (changes.buttons ?? [])
      : (this.readButtons(form) ?? (await this.loadDefaultButtons()));
    const inlineEntries = collectFormInlineButtons(
      (finalButtons ?? []) as unknown as Array<Record<string, unknown>>,
      finalRule,
    );

    // 受控 DDL：先改物理表，成功后才更新元数据（失败时元数据保持原状）
    if (fieldsChanged) {
      await this.applyFieldEvolutionDdl(form.tableName, existingFields, fields);
    }

    if (Object.keys(changes).length > 0) {
      await this.FormDef.update({ id: form.id }, changes);
    }
    await syncFormInlineButtonConfigs(Number(form.id), inlineEntries);
    return this.getForm(Number(form.id));
  }

  /** 删除表单（软删进入回收站，记录删除人/删除时间）：仅软删元数据，绝不 DROP 业务表（ADR-0002） */
  async deleteForm(rawId: unknown, deletedBy: number): Promise<void> {
    const form = await this.getActiveForm(rawId);
    await this.FormDef.update({ id: form.id }, { isDeleted: true, deletedBy, deletedAt: new Date() });
  }

  /**
   * 批量删除表单（整批原子软删进入回收站）：先校验全部 id 存在且未软删，
   * 任一不可删则整批失败并返回具体原因（404「表单不存在（ID：x）」），校验通过后再逐个软删元数据并记录删除人/删除时间；
   * 绝不 DROP 业务表（ADR-0002）。
   */
  async batchDeleteForms(input: unknown, deletedBy: number): Promise<void> {
    const ids = parseBatchDeleteIds(input);
    const forms: FormDef[] = [];
    for (const id of ids) {
      const form = await this.FormDef.findOne({ id });
      if (!form || form.isDeleted) {
        throw new ApiError(404, `表单不存在（ID：${id}）`);
      }
      forms.push(form);
    }
    const deletedAt = new Date();
    for (const form of forms) {
      await this.FormDef.update({ id: form.id }, { isDeleted: true, deletedBy, deletedAt });
    }
  }

  /** 取未软删的表单定义模型（记录 API / 菜单目标校验复用） */
  async getActiveForm(rawId: unknown): Promise<FormDef> {
    const id = parseFormId(rawId);
    const form = await this.FormDef.findOne({ id });
    if (!form || form.isDeleted) {
      throw new ApiError(404, '表单不存在');
    }
    return form;
  }

  /**
   * 按 id 取表单定义（含已软删）：回收站读取已删除记录用——回收站数据页签按全部表单（含已软删定义）列出已删记录，
   * 表单定义被软删后其已删记录仍需可查看；id 非法或表单不存在统一返回 404「记录不存在」（不向回收站接口暴露表单是否存在）。
   */
  async getFormIncludingDeleted(rawId: unknown): Promise<FormDef> {
    const id = typeof rawId === 'number' ? rawId : Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(404, '记录不存在');
    }
    const form = await this.FormDef.find({ id }).unscoped.first;
    if (!form) {
      throw new ApiError(404, '记录不存在');
    }
    return form;
  }

  toFormItem(form: FormDef, defaultButtons: FormButtonConfig[] = []): FormItem {
    const stored = this.readButtons(form);
    const fields = this.readFields(form);
    const layout = this.readLayout(form);
    const bundle = this.readRuleBundle(form) ?? { rule: convertSchemaToRule(fields, layout), option: {} };
    return {
      id: Number(form.id),
      name: form.name,
      tableName: form.tableName,
      fields,
      layout,
      rule: bundle.rule,
      option: bundle.option,
      draftEnabled: form.draftEnabled === true || Number(form.draftEnabled) === 1,
      buttons: stored ?? defaultButtons,
      settings: this.readSettings(form),
      createdAt: formatDateTime(form.createdAt),
      updatedAt: formatDateTime(form.updatedAt),
    };
  }

  /** 读取存储的 { rule, option } 契约；历史旧表单（rule 为 null/损坏）返回 null 由读取侧自动转换 */
  private readRuleBundle(form: FormDef): FormRuleBundle | null {
    let raw = form.rule as unknown;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw) as unknown;
      } catch {
        return null;
      }
    }
    if (!isPlainObject(raw) || !Array.isArray(raw.rule)) {
      return null;
    }
    const option = isPlainObject(raw.option) ? (raw.option as FormRuleOption) : {};
    return { rule: raw.rule as FormRuleNode[], option };
  }

  private readButtons(form: FormDef): FormButtonConfig[] | null {
    if (form.buttons === null || form.buttons === undefined) {
      return null;
    }
    return readJsonArray<FormButtonConfig>(form.buttons as unknown);
  }

  /** 默认表单按钮配置：提交/保存/保存草稿（按内置标准按钮目录解析） */
  private async loadDefaultButtons(): Promise<FormButtonConfig[]> {
    const buttons = await SysButton.find();
    const byCode = new Map(buttons.map((button) => [button.code, button]));
    const defaults: FormButtonConfig[] = [];
    let sort = 10;
    for (const code of ['action:submit', 'action:save', 'action:saveDraft']) {
      const button = byCode.get(code);
      if (button) {
        defaults.push({ buttonId: Number(button.id), label: '', icon: '', visible: true, sort });
        sort += 10;
      }
    }
    return defaults;
  }

  /** 原始按钮配置中显式声明的内联自定义按钮键（用于生成自动键时避让） */
  private rawButtonInlineKeys(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
      return [];
    }
    const keys: string[] = [];
    for (const item of raw) {
      if (isPlainObject(item) && typeof item.key === 'string' && item.key.trim() !== '') {
        keys.push(item.key.trim());
      }
    }
    return keys;
  }

  /** 旧按钮目录定义（按 id 索引） */
  private async loadButtonCatalog(): Promise<Map<number, SysButton>> {
    const buttons = await SysButton.find();
    return new Map(buttons.map((button) => [Number(button.id), button]));
  }

  /**
   * 规范化并校验表单按钮配置（v3）：
   * - 标准动作 / 旧目录引用：`{ buttonId, label, icon, visible, sort }`（支持显式 `action` 归一为内置标准动作定义）；
   * - 内联自定义按钮：`{ action: null, buttonId: 0, key, label, icon, buttonStyle, position, visible, sort, events }`
   *   （名称必填、按钮键合法且表单内唯一、事件仅 click 且函数源码语法校验）；
   * - 旧目录自定义按钮（type=custom，含 script）引用自动转换为内联自定义按钮：原 script 包装为 click 事件
   *   `function onClick($inject){...}`（保留 api/ctx 注入），行为不变；
   * - 本地名称/图标为字符串（≤64）；显隐为布尔；排序为整数（缺省按顺序 10、20…）。
   */
  private async parseFormButtons(
    raw: unknown,
    reservedKeys: Set<string> = new Set(),
  ): Promise<FormButtonConfig[] | null> {
    if (raw === undefined || raw === null) {
      return null;
    }
    if (!Array.isArray(raw)) {
      throw new ApiError(400, '表单按钮配置格式错误，应为数组');
    }
    if (raw.length > 50) {
      throw new ApiError(400, '表单按钮配置数量不能超过 50 个');
    }
    const catalog = await this.loadButtonCatalog();
    const byCode = new Map([...catalog.values()].map((button) => [button.code, button]));
    const seen = new Set<number>();
    const seenKeys = new Set<string>();
    let autoKeyIndex = 0;
    const nextAutoKey = (): string => {
      let key: string;
      do {
        autoKeyIndex += 1;
        key = `custom${autoKeyIndex}`;
      } while (reservedKeys.has(key) || seenKeys.has(key));
      return key;
    };
    const result: FormButtonConfig[] = [];
    for (let index = 0; index < raw.length; index += 1) {
      const item = raw[index];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new ApiError(400, `表单按钮配置第 ${index + 1} 项格式错误`);
      }
      const entry = item as Record<string, unknown>;
      const rawId = entry.buttonId;
      const buttonId =
        typeof rawId === 'number'
          ? rawId
          : typeof rawId === 'string' && /^\d+$/.test(rawId.trim())
            ? Number(rawId.trim())
            : NaN;
      const hasActionKey = entry.action !== undefined && entry.action !== null && entry.action !== '';
      const rawKey = typeof entry.key === 'string' ? entry.key.trim() : '';
      const referencesCatalog = Number.isSafeInteger(buttonId) && buttonId > 0;
      const isInlineCustom =
        !hasActionKey &&
        !referencesCatalog &&
        (rawKey !== '' ||
          entry.action === null ||
          entry.events !== undefined ||
          entry.label !== undefined ||
          entry.key !== undefined);

      if (isInlineCustom) {
        const label = this.parseButtonConfigText(entry.label, rawKey || '自定义按钮', '按钮名称');
        if (label === '') {
          throw new ApiError(400, `表单自定义按钮「${rawKey || '自定义按钮'}」名称不能为空`);
        }
        let key: string;
        if (rawKey !== '') {
          if (!CUSTOM_BUTTON_KEY_PATTERN.test(rawKey)) {
            throw new ApiError(
              400,
              `表单自定义按钮键「${rawKey}」格式不正确，须以字母开头，仅含字母/数字/下划线/连字符且不超过 32 个字符`,
            );
          }
          key = rawKey;
        } else {
          key = nextAutoKey();
        }
        if (seenKeys.has(key)) {
          throw new ApiError(400, `表单自定义按钮键「${key}」重复`);
        }
        seenKeys.add(key);
        const icon = this.parseButtonConfigText(entry.icon, label, '按钮图标');
        let visible = true;
        if (entry.visible !== undefined && entry.visible !== null) {
          if (typeof entry.visible !== 'boolean') {
            throw new ApiError(400, `表单按钮配置「${label}」的显隐必须为布尔值`);
          }
          visible = entry.visible;
        }
        let sort: number;
        if (entry.sort === undefined || entry.sort === null) {
          sort = (index + 1) * 10;
        } else if (typeof entry.sort === 'number' && Number.isInteger(entry.sort)) {
          sort = entry.sort;
        } else {
          throw new ApiError(400, `表单按钮配置「${label}」的排序必须为整数`);
        }
        let position: FormButtonPosition = 'formFooter';
        if (entry.position !== undefined && entry.position !== null && entry.position !== '') {
          if (
            typeof entry.position !== 'string' ||
            !(FORM_BUTTON_POSITIONS as readonly string[]).includes(entry.position)
          ) {
            throw new ApiError(400, `表单按钮配置「${label}」的位置不支持`);
          }
          position = entry.position as FormButtonPosition;
        }
        let buttonStyle: FormButtonStyle = 'default';
        if (entry.buttonStyle !== undefined && entry.buttonStyle !== null && entry.buttonStyle !== '') {
          if (
            typeof entry.buttonStyle !== 'string' ||
            !(FORM_BUTTON_STYLES as readonly string[]).includes(entry.buttonStyle)
          ) {
            throw new ApiError(400, `表单按钮配置「${label}」的按钮样式不支持`);
          }
          buttonStyle = entry.buttonStyle as FormButtonStyle;
        }
        const events = parseButtonEvents(entry.events, `表单按钮配置「${label}」`);
        result.push({
          action: null,
          buttonId: 0,
          key,
          label,
          icon,
          visible,
          sort,
          position,
          buttonStyle,
          events,
        });
        continue;
      }

      if (hasActionKey) {
        if (!isFormStandardButtonAction(entry.action)) {
          throw new ApiError(400, `表单按钮配置不支持的动作「${String(entry.action)}」`);
        }
        const def = byCode.get(`action:${entry.action}`);
        if (!def) {
          throw new ApiError(400, `表单按钮配置缺少内置标准按钮定义（${entry.action}）`);
        }
        if (seen.has(Number(def.id))) {
          throw new ApiError(400, `表单按钮配置「${def.name}」重复`);
        }
        seen.add(Number(def.id));
        const label = this.parseButtonConfigText(entry.label, def.name, '按钮名称');
        const icon = this.parseButtonConfigText(entry.icon, def.name, '按钮图标');
        let visible = true;
        if (entry.visible !== undefined && entry.visible !== null) {
          if (typeof entry.visible !== 'boolean') {
            throw new ApiError(400, `表单按钮配置「${def.name}」的显隐必须为布尔值`);
          }
          visible = entry.visible;
        }
        let sort: number;
        if (entry.sort === undefined || entry.sort === null) {
          sort = (index + 1) * 10;
        } else if (typeof entry.sort === 'number' && Number.isInteger(entry.sort)) {
          sort = entry.sort;
        } else {
          throw new ApiError(400, `表单按钮配置「${def.name}」的排序必须为整数`);
        }
        result.push({ buttonId: Number(def.id), label, icon, visible, sort });
        continue;
      }

      if (!Number.isSafeInteger(buttonId) || buttonId <= 0) {
        throw new ApiError(400, '表单按钮配置缺少有效的按钮 ID');
      }
      const def = catalog.get(buttonId);
      if (!def) {
        throw new ApiError(400, `表单按钮配置引用了不存在的按钮（ID：${buttonId}）`);
      }
      if (seen.has(buttonId)) {
        throw new ApiError(400, `表单按钮配置「${def.name}」重复`);
      }
      seen.add(buttonId);
      const label = this.parseButtonConfigText(entry.label, def.name, '按钮名称');
      const icon = this.parseButtonConfigText(entry.icon, def.name, '按钮图标');
      let visible = true;
      if (entry.visible !== undefined && entry.visible !== null) {
        if (typeof entry.visible !== 'boolean') {
          throw new ApiError(400, `表单按钮配置「${def.name}」的显隐必须为布尔值`);
        }
        visible = entry.visible;
      }
      let sort: number;
      if (entry.sort === undefined || entry.sort === null) {
        sort = (index + 1) * 10;
      } else if (typeof entry.sort === 'number' && Number.isInteger(entry.sort)) {
        sort = entry.sort;
      } else {
        throw new ApiError(400, `表单按钮配置「${def.name}」的排序必须为整数`);
      }
      if (def.type === 'custom' && !isInlineCustomButtonCode(def.code)) {
        // 旧目录自定义按钮引用 → 内联自定义按钮（原 script 包装为 click 事件函数，保留 api/ctx 注入）
        const key = uniqueCustomButtonKey(def.code || `form_${def.id}`, new Set([...reservedKeys, ...seenKeys]));
        seenKeys.add(key);
        const resolvedLabel = label || def.name || '自定义按钮';
        // 表单按钮 icon 为空 = 真无图标（不回退按钮定义图标）
        const resolvedIcon = icon;
        let position: FormButtonPosition = 'formFooter';
        if (entry.position !== undefined && entry.position !== null && entry.position !== '') {
          if (
            typeof entry.position !== 'string' ||
            !(FORM_BUTTON_POSITIONS as readonly string[]).includes(entry.position)
          ) {
            throw new ApiError(400, `表单按钮配置「${resolvedLabel}」的位置不支持`);
          }
          position = entry.position as FormButtonPosition;
        } else if ((FORM_BUTTON_POSITIONS as readonly string[]).includes(def.position)) {
          position = def.position as FormButtonPosition;
        }
        const script = (def.script ?? '').trim();
        const events: Record<string, string> = script !== '' ? { click: wrapLegacyScriptAsClickEvent(script) } : {};
        result.push({
          action: null,
          buttonId: 0,
          key,
          label: resolvedLabel,
          icon: resolvedIcon,
          visible,
          sort,
          position,
          buttonStyle: 'default',
          events,
        });
        continue;
      }
      result.push({ buttonId, label, icon, visible, sort });
    }
    return result;
  }

  private parseButtonConfigText(value: unknown, buttonName: string, fieldLabel: string): string {
    if (value === undefined || value === null) {
      return '';
    }
    if (typeof value !== 'string') {
      throw new ApiError(400, `表单按钮配置「${buttonName}」的${fieldLabel}必须是字符串`);
    }
    const text = value.trim();
    if (text.length > 64) {
      throw new ApiError(400, `表单按钮配置「${buttonName}」的${fieldLabel}不能超过 64 个字符`);
    }
    return text;
  }

  private readFields(form: FormDef): FormField[] {
    return this.normalizeStoredFields(readJsonArray<FormField>(form.fields as unknown));
  }

  /** 兼容 #9 之前保存的字段元数据：缺失 hidden 时视为未隐藏 */
  private normalizeStoredFields(fields: unknown[]): FormField[] {
    return (fields as FormField[]).map((field) => ({ ...field, hidden: field.hidden === true }));
  }

  private readLayout(form: FormDef): FormLayoutNode[] {
    return readJsonArray<FormLayoutNode>(form.layout as unknown);
  }

  /** 读取表单级配置：null/历史数据回退默认配置 */
  private readSettings(form: FormDef): FormSettings {
    let raw = form.settings as unknown;
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw) as unknown;
      } catch {
        raw = null;
      }
    }
    try {
      return normalizeFormSettings(raw, defaultFormSettings());
    } catch {
      return defaultFormSettings();
    }
  }

  /** 全局按钮目录中现有按钮定义 id 集合（布局按钮节点引用校验用） */
  private async loadButtonIds(): Promise<Set<number>> {
    const buttons = await SysButton.find();
    return new Set(buttons.map((button) => Number(button.id)));
  }

  /** 不允许删除字段列：既有字段必须全部保留（只能隐藏/停用） */
  private assertNoFieldRemoved(existing: FormField[], next: FormField[]): void {
    const nextNames = new Set(next.map((field) => field.name));
    for (const field of existing) {
      if (!nextNames.has(field.name)) {
        throw new ApiError(400, `字段「${field.label}」不可删除，只能隐藏/停用`);
      }
    }
  }

  /** 关联表单字段必须指向存在且未软删的目标表单 */
  private async assertRelationTargets(fields: FormField[]): Promise<void> {
    for (const field of fields) {
      if (field.type !== 'relation') {
        continue;
      }
      const targetId = field.targetFormId;
      const target = targetId ? await this.FormDef.findOne({ id: targetId }) : null;
      if (!target || target.isDeleted) {
        throw new ApiError(400, `关联表单字段「${field.label}」的目标表单不存在`);
      }
    }
  }

  /**
   * 带出字段映射校验：目标字段须存在且为普通字段或隐藏域（非自身/非业务组件/非子表单），同一选择器内目标不重复。
   */
  private assertCarryOverTargets(fields: FormField[]): void {
    const byName = new Map(fields.map((field) => [field.name, field]));
    for (const field of fields) {
      if (!field.carryOver || field.carryOver.length === 0) {
        continue;
      }
      const seenTargets = new Set<string>();
      for (const mapping of field.carryOver) {
        const target = byName.get(mapping.target);
        if (!target) {
          throw new ApiError(400, `字段「${field.label}」的带出目标字段「${mapping.target}」不存在`);
        }
        if (target.name === field.name) {
          throw new ApiError(400, `字段「${field.label}」的带出目标字段不能是自身`);
        }
        if (!CARRY_TARGET_TYPES.includes(target.type)) {
          throw new ApiError(400, `字段「${field.label}」的带出目标字段「${target.label}」不支持作为带出目标`);
        }
        if (seenTargets.has(target.name)) {
          throw new ApiError(400, `字段「${field.label}」的带出目标字段「${target.label}」重复`);
        }
        seenTargets.add(target.name);
      }
    }
  }

  /**
   * 字段联动（control）校验：条件字段须存在且非自身、运算符须在该字段类型的统一白名单内、
   * 条件值按统一运算符语义规范化（原地写回规范化后的条件值）。
   */
  private assertFieldControls(fields: FormField[]): void {
    const byName = new Map(fields.map((field) => [field.name, field]));
    for (const field of fields) {
      if (!field.control) {
        continue;
      }
      for (const key of ['show', 'hide', 'disable', 'enable'] as const) {
        const group = field.control[key];
        if (!group) {
          continue;
        }
        for (const condition of group.conditions) {
          const target = byName.get(condition.field);
          if (!target) {
            throw new ApiError(400, `字段「${field.label}」的联动条件字段「${condition.field}」不存在`);
          }
          if (target.name === field.name) {
            throw new ApiError(400, `字段「${field.label}」的联动条件不能引用自身`);
          }
          if (!operatorsForFieldType(target.type).includes(condition.operator)) {
            throw new ApiError(
              400,
              `字段「${field.label}」的联动条件运算符「${condition.operator}」不适用于字段「${target.label}」`,
            );
          }
          condition.value = normalizeValueByOperator(target, condition.operator, condition.value, '条件值');
        }
      }
    }
  }

  /**
   * 计算公式引用校验：引用字段必须存在（只认主表单字段列名）、不能引用自身、不能形成循环引用。
   * 旧公式豁免：对比本次提交与既有定义中字段的 props.lcComputed（派生读模型 field.computed），
   * 未变更的旧公式跳过三条新增校验（既有语法校验在规范化阶段照常执行）；新增或变更的公式走完整校验。
   */
  private assertFormFormulaReferences(fields: FormField[], existingFields?: FormField[]): void {
    const skipReferenceCheck = new Set<string>();
    if (existingFields) {
      const existingByName = new Map(existingFields.map((field) => [field.name, field]));
      for (const field of fields) {
        const expression = typeof field.computed === 'string' ? field.computed.trim() : '';
        if (!expression) {
          continue;
        }
        const previous = existingByName.get(field.name);
        const previousExpression = typeof previous?.computed === 'string' ? previous.computed.trim() : '';
        if (previous && previousExpression === expression) {
          skipReferenceCheck.add(field.name);
        }
      }
    }
    const issues = analyzeFormulaFields(
      fields.map((field) => ({ name: field.name, label: field.label, computed: field.computed })),
      { skipReferenceCheck },
    );
    if (issues.length > 0) {
      throw new ApiError(400, issues[0].message);
    }
  }

  /** 保存含流水号字段的表单时确保序号计数器元数据表 serial_counter 已创建 */
  private async ensureSerialCounter(fields: FormField[]): Promise<void> {
    if (fields.some((field) => field.type === 'serial')) {
      await this.serialService.ensureCounterTable();
    }
  }

  /**
   * 受控 DDL 演进（ADR-0002）：修改字段类型 MODIFY COLUMN、新增字段 ADD COLUMN（均为可空列）。
   * 所有变更合并为单条 ALTER TABLE（MySQL 8+ 原子 DDL：任一步失败则整条回滚，物理列保持原状）；
   * 不提供 DROP COLUMN 能力。
   */
  private async applyFieldEvolutionDdl(tableName: string, existing: FormField[], next: FormField[]): Promise<void> {
    const existingByName = new Map(existing.map((field) => [field.name, field]));
    const modified: FormField[] = [];
    const added: FormField[] = [];
    for (const field of next) {
      const previous = existingByName.get(field.name);
      if (!previous) {
        added.push(field);
        continue;
      }
      if (columnTypeForField(previous) !== columnTypeForField(field)) {
        modified.push(field);
      }
    }
    if (modified.length === 0 && added.length === 0) {
      return;
    }
    const clauses = [
      ...modified.map((field) => `MODIFY COLUMN ${quoteIdentifier(field.name)} ${columnTypeForField(field)} NULL`),
      ...added.map((field) => `ADD COLUMN ${quoteIdentifier(field.name)} ${columnTypeForField(field)} NULL`),
    ];
    try {
      await this.FormDef.query(`ALTER TABLE ${quoteIdentifier(tableName)} ${clauses.join(', ')}`);
    } catch (error) {
      // 原子 DDL 失败：物理列未变，且元数据尚未落库，字段类型与表单定义保持原状
      throw new ApiError(400, this.buildFieldEvolutionErrorMessage(error, modified, added));
    }
  }

  /** 将 MySQL DDL 失败详情转为明确的字段级中文错误（尽量指明字段标签） */
  private buildFieldEvolutionErrorMessage(error: unknown, modified: FormField[], added: FormField[]): string {
    const detail = error instanceof Error ? error.message : String(error);
    const matchedName = /column '([^']+)'/i.exec(detail)?.[1] ?? '';
    const candidates = [...modified, ...added];
    const matched = matchedName ? candidates.find((field) => field.name === matchedName) : undefined;
    const target = matched ?? (modified.length === 1 ? modified[0] : undefined);
    if (target) {
      const action = modified.includes(target) ? '类型转换失败' : '新增失败';
      return `字段「${target.label}」${action}：${detail}`;
    }
    if (added.length === 1 && modified.length === 0) {
      return `字段「${added[0].label}」新增失败：${detail}`;
    }
    return `字段演进失败：${detail}`;
  }

  /** 表名唯一性：不得与任何表单定义（含已软删）或数据库中已有物理表重名 */
  private async ensureTableNameAvailable(tableName: string): Promise<void> {
    const existing = await this.FormDef.findOne({ tableName });
    if (existing) {
      throw new ApiError(400, `表名「${tableName}」已存在`);
    }
    const result = await rawQuery(
      this.FormDef,
      `SELECT TABLE_NAME AS table_name
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [tableName],
    );
    const rows = result.rows ?? [];
    if (rows.length > 0) {
      throw new ApiError(400, `表名「${tableName}」已存在`);
    }
  }
}
