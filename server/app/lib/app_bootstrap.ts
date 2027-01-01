import os from 'node:os';
import path from 'node:path';
import { hash } from 'bcryptjs';
import mysql from 'mysql2/promise';
import type { Application, ILifecycleBoot } from 'egg';
import {
  applyCoreSchemaHardening,
  backupCoreTablesInDatabase,
  backupDatabaseWithMysqldump,
  dropHardeningBackupTables,
  isCoreSchemaBroken,
  type SchemaQueryable,
} from '../lib/schema_hardening.ts';
import {
  BCRYPT_ROUNDS,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
  SysUser,
} from '../module/auth/model/SysUser.ts';
import { DEFAULT_DEPT_NAME, SysDept } from '../module/dept/model/SysDept.ts';
import { SysDeptLeader } from '../module/dept/model/SysDeptLeader.ts';
import { SysUserDept } from '../module/dept/model/SysUserDept.ts';
import {
  BUILTIN_MENUS,
  LEGACY_BUILTIN_MENU_ICONS,
  LEGACY_BUILTIN_MENU_NAMES,
  REMOVED_BUILTIN_MENU_CODES,
  SysMenu,
} from '../module/menu/model/SysMenu.ts';
import { STANDARD_BUTTONS, MENU_DEFAULT_BUTTON_ACTIONS, SysButton } from '../module/button/model/SysButton.ts';
import { SysMenuButton } from '../module/button/model/SysMenuButton.ts';
import { SysRoleButton } from '../module/role/model/SysRoleButton.ts';
import { SysRoleMenu } from '../module/role/model/SysRoleMenu.ts';
import { BUILTIN_APP_ONLY_BUTTON_DEFS } from '../module/perm/lib/fixed_buttons.ts';
import { syncBuiltinAppButtonConfigs } from '../module/perm/service/builtin_buttons.ts';
import { migrateLegacyRoleButtonGrants } from '../module/perm/service/button_grants.ts';
import { migrateLegacyViewButtons } from '../module/view/lib/view-button-migration.ts';
import { migrateLegacyFormButtons } from '../module/form/lib/form-button-migration.ts';
import { cleanupLegacyCustomButtons } from '../module/button/lib/legacy-cleanup.ts';
import { BUSINESS_ROOT_FOLDER, SYSTEM_ROOT_FOLDER, SysFileFolder } from '../module/file/model/SysFileFolder.ts';
import { SysDeployEnv } from '../module/release/model/SysDeployEnv.ts';
import { DEFAULT_ENV_SEEDS } from '../module/release/lib/release_runtime.ts';
import { IDENTIFIER_PATTERN } from '../module/form/lib/schema.ts';

/**
 * 应用启动钩子：
 * 1. 兼容旧库：若 sys_user 表已存在但缺少后续版本新增的列（dept_id/phone/email/avatar_file_id），先幂等补齐；
 * 2. 自动创建缺失的元数据表（Leoric realm.sync，仅创建不存在的表）；
 * 3. 空库（sys_user 无任何记录）时种子内置超级管理员 admin/123456（bcryptjs 哈希），重复启动不重复种子；
 * 4. 空库（sys_dept 无任何记录）时种子默认部门「总部」；admin 未分配部门时归属「总部」；
 * 5. 按内置 code 幂等补齐 14 个内置菜单：缺失才创建；仅当名称仍为旧默认名时执行改名迁移（如「流程中心」→「工作台」），
 *    管理员自定义的名称/图标/排序不覆盖，
 *    重复启动不重复种子；
 * 6. 启动幂等清理已移除的内置菜单（v3 移除「按钮管理」button-manage）：清理旧库残留的菜单及其菜单按钮配置、
 *    v1 按钮与角色授权关系；
 * 7. 启动幂等同步内置应用固定按钮（ADR-0011）为菜单按钮配置（不可增删改）；首次同步时为已拥有该应用
 *    菜单权限的角色自动授予全部固定按钮（升级不缩小权限），重复启动不重复授予；
 * 8. 启动幂等迁移旧视图/表单自定义按钮为内联自定义按钮，并清理已迁移完成、不再被引用的旧自定义按钮定义（票 #66）。
 */
export class AppBootstrap implements ILifecycleBoot {
  private readonly app: Application;

  constructor(app: Application) {
    this.app = app;
  }

  async willReady(): Promise<void> {
    // metadataOnly 仅用于离线生成 manifest：跳过 DB 连接/建表/种子迁移等运行期钩子（此时 ORM configDidLoad 不执行）
    if ((this.app.options as { metadataOnly?: boolean } | undefined)?.metadataOnly) return;
    // 票 #69：已存在的导入旧表若缺 PK/自增或时间列仍是 varchar，必须在 ensureLegacy*Columns、realm.sync
    // 与写入型迁移（migrateLegacyUserDepts 等）之前完成安全治理；健康库/空库仅 1 次 information_schema 快查即跳过。
    await this.ensureCoreSchemaHardened();

    // orm-plugin 已在 didLoad 阶段完成模型注册与连接
    const realm = this.app.leoricRegister.getOrCreateRealm(undefined);
    await this.ensureLegacyUserColumns(realm);
    await this.ensureLegacyViewColumns(realm);
    await this.ensureLegacyFlowColumns(realm);
    await this.ensureLegacyMenuColumns(realm);
    await this.ensureLegacyButtonColumns(realm);
    await this.ensureLegacyRoleButtonColumns(realm);
    await this.ensureLegacyFormColumns(realm);
    await this.ensureLegacyFlowDefColumns(realm);
    await this.ensureLegacySettingsColumns(realm);
    await this.ensureLegacyFileColumns(realm);
    await this.ensureLegacyDeployServerColumns(realm);
    await this.ensureLegacySoftDeleteColumns(realm);
    await this.ensureLegacyBusinessTableColumns(realm);
    await this.ensureLegacyDataPermissionColumns(realm);
    await realm.sync();
    // 新库由 realm.sync 按模型建表（is_deleted 未声明默认值），此处补齐 NOT NULL DEFAULT 0 以兼容省略该列的旧写入
    await this.ensureLegacySoftDeleteColumns(realm);
    // 同理：新库由模型建出 data_permission 列后补齐 NOT NULL DEFAULT 0
    await this.ensureLegacyDataPermissionColumns(realm);

    await this.seedAdminUser();
    await this.seedDefaultDept();
    await this.migrateLegacyUserDepts();
    await this.migrateLegacyDeptLeaders();
    await this.seedBuiltinMenus();
    await this.cleanupRemovedBuiltinMenus();
    await this.seedBuiltinButtons();
    await this.seedLegacyMenuButtonConfigs();
    const fixedButtonSync = await syncBuiltinAppButtonConfigs();
    if (
      fixedButtonSync.createdConfigs > 0 ||
      fixedButtonSync.normalizedConfigs > 0 ||
      fixedButtonSync.removedConfigs > 0 ||
      fixedButtonSync.grantedGrants > 0
    ) {
      this.app.logger.info(
        '[bootstrap] synced builtin app fixed buttons: created=%d normalized=%d removed=%d granted=%d',
        fixedButtonSync.createdConfigs,
        fixedButtonSync.normalizedConfigs,
        fixedButtonSync.removedConfigs,
        fixedButtonSync.grantedGrants,
      );
    }
    const migratedRoleButtons = await migrateLegacyRoleButtonGrants();
    if (migratedRoleButtons > 0) {
      this.app.logger.info('[bootstrap] migrated %d legacy role button grant(s)', migratedRoleButtons);
    }
    const migratedViewButtons = await migrateLegacyViewButtons();
    if (migratedViewButtons.migratedButtons > 0 || migratedViewButtons.migratedViews > 0) {
      this.app.logger.info(
        '[bootstrap] migrated %d legacy view custom button(s) in %d view(s), %d grant(s)',
        migratedViewButtons.migratedButtons,
        migratedViewButtons.migratedViews,
        migratedViewButtons.migratedGrants,
      );
    }
    const migratedFormButtons = await migrateLegacyFormButtons();
    if (migratedFormButtons.migratedButtons > 0 || migratedFormButtons.migratedForms > 0) {
      this.app.logger.info(
        '[bootstrap] migrated %d legacy form custom button(s) in %d form(s), %d grant(s)',
        migratedFormButtons.migratedButtons,
        migratedFormButtons.migratedForms,
        migratedFormButtons.migratedGrants,
      );
    }
    const legacyButtonCleanup = await cleanupLegacyCustomButtons();
    if (legacyButtonCleanup.removed > 0) {
      this.app.logger.info('[bootstrap] cleaned %d migrated legacy custom button(s)', legacyButtonCleanup.removed);
    }
    await this.seedFileRootFolders();
    await this.seedDeployEnvs();
  }

  /** 幂等种子「发布管理」环境目标配置行（test/prod 各一行，已存在不覆盖） */
  private async seedDeployEnvs(): Promise<void> {
    for (const seed of DEFAULT_ENV_SEEDS) {
      const existing = await SysDeployEnv.findOne({ envKey: seed.envKey });
      if (existing) {
        continue;
      }
      await SysDeployEnv.create({
        envKey: seed.envKey,
        serverId: null,
        domain: seed.domain,
        backendPort: seed.backendPort,
        sslMode: 'certbot',
        certMeta: null,
        maintenanceMode: false,
      });
    }
  }

  /**
   * 核心表物理结构启动安全网（票 #69 切片 A）：
   * - 快查 isCoreSchemaBroken 未命中时立即返回（不建临时表、不跑 mysqldump）；
   * - unittest 环境用库内 `_harden_bak_*` 临时备份表，治理成功后删除（失败保留以便恢复）；
   * - 非 unittest 环境先 mysqldump 到 SCHEMA_BACKUP_DIR || os.tmpdir()/lingcraft-schema-backups，非空备份成功后才治理。
   */
  private async ensureCoreSchemaHardened(): Promise<void> {
    const orm = this.app.config.orm as unknown as {
      host: string;
      port: number | string;
      user: string;
      password: string;
      database: string;
    };
    const dbConfig = {
      host: orm.host,
      port: Number(orm.port || 3306),
      user: orm.user,
      password: orm.password,
      database: orm.database,
    };
    const connection = await mysql.createConnection({
      ...dbConfig,
      charset: 'utf8mb4_unicode_ci',
      allowPublicKeyRetrieval: true,
    });
    const queryable = connection as unknown as SchemaQueryable;
    try {
      if (!(await isCoreSchemaBroken(queryable))) {
        return;
      }

      const logger = (message: string) => this.app.logger.info('[bootstrap][schema-hardening] %s', message);
      const isUnittest = this.app.config.env === 'unittest' || process.env.NODE_ENV === 'unittest';
      if (isUnittest) {
        let backupTables: string[] = [];
        let succeeded = false;
        try {
          await applyCoreSchemaHardening(queryable, {
            logger,
            beforeApply: async () => {
              backupTables = await backupCoreTablesInDatabase(queryable);
            },
          });
          succeeded = true;
        } finally {
          if (succeeded && backupTables.length > 0) {
            await dropHardeningBackupTables(queryable, backupTables);
          }
        }
      } else {
        const backupDir = process.env.SCHEMA_BACKUP_DIR || path.join(os.tmpdir(), 'lingcraft-schema-backups');
        await applyCoreSchemaHardening(queryable, {
          logger,
          beforeApply: async () => {
            const backup = await backupDatabaseWithMysqldump(dbConfig, backupDir);
            this.app.logger.info(
              '[bootstrap] schema hardening mysqldump backup: %s (%d bytes)',
              backup.filePath,
              backup.sizeBytes,
            );
          },
        });
      }
      this.app.logger.info('[bootstrap] core schema hardening completed');
    } finally {
      await connection.end();
    }
  }

  /**
   * 旧开发库的 sys_user 由早期版本创建，realm.sync 不会改动已存在的表；
   * 这里幂等补齐新增列，避免旧库启动后用户查询/写入缺失字段。
   */
  private async ensureLegacyUserColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_user'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：sys_user 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const existing = new Set(rows.map((row) => String(Object.values(row)[0]).toLowerCase()));
    const additions: string[] = [];
    if (!existing.has('dept_id')) additions.push('ADD COLUMN `dept_id` BIGINT NULL');
    if (!existing.has('phone')) additions.push('ADD COLUMN `phone` VARCHAR(32) NULL');
    if (!existing.has('id_card')) additions.push('ADD COLUMN `id_card` VARCHAR(18) NULL');
    if (!existing.has('last_seen_at')) additions.push('ADD COLUMN `last_seen_at` DATETIME NULL');
    if (!existing.has('email')) additions.push('ADD COLUMN `email` VARCHAR(128) NULL');
    if (!existing.has('avatar_file_id')) additions.push('ADD COLUMN `avatar_file_id` BIGINT NULL');
    if (additions.length > 0) {
      await realm.query(`ALTER TABLE \`sys_user\` ${additions.join(', ')}`);
      this.app.logger.info('[bootstrap] added missing sys_user column(s): %s', additions.join(', '));
    }
  }

  /**
   * 旧开发库的 view_def 由 #11 创建（仅单表单数据源），realm.sync 不会改动已存在的表；
   * 这里幂等补齐数据源类型/API 配置列，并允许 form_id 为空（自定义 API 数据源无表单）。
   */
  private async ensureLegacyViewColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'view_def'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：view_def 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const columns = new Map<string, string>();
    for (const row of rows) {
      const name = String(row.column_name ?? Object.values(row)[0]).toLowerCase();
      const nullable = String(row.is_nullable ?? Object.values(row)[1] ?? '').toUpperCase();
      columns.set(name, nullable);
    }
    const additions: string[] = [];
    if (!columns.has('source_type')) additions.push("ADD COLUMN `source_type` VARCHAR(16) NOT NULL DEFAULT 'single'");
    if (!columns.has('api_config')) additions.push('ADD COLUMN `api_config` JSON NULL');
    if (!columns.has('joins')) additions.push('ADD COLUMN `joins` JSON NULL');
    if (!columns.has('selection_mode'))
      additions.push("ADD COLUMN `selection_mode` VARCHAR(16) NOT NULL DEFAULT 'multi'");
    if (!columns.has('buttons')) additions.push('ADD COLUMN `buttons` JSON NULL');
    if (columns.has('form_id') && columns.get('form_id') === 'NO')
      additions.push('MODIFY COLUMN `form_id` BIGINT NULL');
    if (additions.length > 0) {
      await realm.query(`ALTER TABLE \`view_def\` ${additions.join(', ')}`);
      this.app.logger.info('[bootstrap] migrated view_def columns: %s', additions.join(', '));
    }
  }

  /**
   * 旧开发库的 flow_approval_record 由 #13 创建（无驳回目标/转交流水字段，task_id 非空），
   * realm.sync 不会改动已存在的表；这里幂等补齐 #15 新增列并允许 task_id 为空（撤回记录无关联任务）。
   * 票 #106：flow_approval_record 与 flow_task 增轮次列 round（存量可空，读侧按路由与任务顺序推导）。
   */
  private async ensureLegacyFlowColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'flow_approval_record'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length > 0) {
      const columns = new Map<string, string>();
      for (const row of rows) {
        const name = String(row.column_name ?? Object.values(row)[0]).toLowerCase();
        const nullable = String(row.is_nullable ?? Object.values(row)[1] ?? '').toUpperCase();
        columns.set(name, nullable);
      }
      const additions: string[] = [];
      if (!columns.has('target_node_id')) additions.push('ADD COLUMN `target_node_id` VARCHAR(64) NULL');
      if (!columns.has('target_node_name')) additions.push('ADD COLUMN `target_node_name` VARCHAR(64) NULL');
      if (!columns.has('target_user_id')) additions.push('ADD COLUMN `target_user_id` BIGINT NULL');
      if (!columns.has('button_id')) additions.push('ADD COLUMN `button_id` BIGINT NULL');
      if (!columns.has('button_code')) additions.push('ADD COLUMN `button_code` VARCHAR(128) NULL');
      if (!columns.has('button_label')) additions.push('ADD COLUMN `button_label` VARCHAR(64) NULL');
      if (!columns.has('round')) additions.push('ADD COLUMN `round` INT NULL');
      if (columns.has('task_id') && columns.get('task_id') === 'NO')
        additions.push('MODIFY COLUMN `task_id` BIGINT NULL');
      if (additions.length > 0) {
        await realm.query(`ALTER TABLE \`flow_approval_record\` ${additions.join(', ')}`);
        this.app.logger.info('[bootstrap] migrated flow_approval_record columns: %s', additions.join(', '));
      }
    }
    const taskResult = (await realm.query(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'flow_task'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const taskRows = Array.isArray(taskResult) ? taskResult : (taskResult?.rows ?? []);
    if (taskRows.length > 0) {
      const taskColumns = new Set(
        taskRows.map((row) => String(row.column_name ?? Object.values(row)[0]).toLowerCase()),
      );
      if (!taskColumns.has('round')) {
        await realm.query('ALTER TABLE `flow_task` ADD COLUMN `round` INT NULL');
        this.app.logger.info('[bootstrap] added missing flow_task column: round');
      }
    }
  }

  /**
   * 旧开发库的 form_def 由 #8 创建（无草稿开关、按钮配置列与表单级配置列），
   * realm.sync 不会改动已存在的表；这里幂等补齐 #32/#33 新增列。
   * 票 #88：删除 merge_save_submit 列；存量 merge_save_submit=1 的表单启动时迁移为 draft_enabled=1（幂等：
   * 迁移后即移除旧列，后续启动不再回写；存量缺列表单补列默认 0 保持原值）。
   */
  private async ensureLegacyFormColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'form_def'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：form_def 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const existing = new Set(rows.map((row) => String(Object.values(row)[0]).toLowerCase()));
    const additions: string[] = [];
    if (!existing.has('draft_enabled')) additions.push('ADD COLUMN `draft_enabled` TINYINT(1) NOT NULL DEFAULT 0');
    if (!existing.has('buttons')) additions.push('ADD COLUMN `buttons` JSON NULL');
    if (!existing.has('settings')) additions.push('ADD COLUMN `settings` JSON NULL');
    if (additions.length > 0) {
      await realm.query(`ALTER TABLE \`form_def\` ${additions.join(', ')}`);
      this.app.logger.info('[bootstrap] added missing form_def column(s): %s', additions.join(', '));
    }
    if (existing.has('merge_save_submit')) {
      await realm.query('UPDATE `form_def` SET `draft_enabled` = 1 WHERE `merge_save_submit` = 1');
      await realm.query('ALTER TABLE `form_def` DROP COLUMN `merge_save_submit`');
      this.app.logger.info('[bootstrap] migrated form_def.merge_save_submit to draft_enabled and dropped old column');
    }
  }

  /**
   * 旧开发库的 flow_def.form_id 非空（#13 建表）；#32 允许表单设置解绑流程（form_id 置空表示未归属任何表单），
   * 这里幂等放开该列可空。
   */
  private async ensureLegacyFlowDefColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'flow_def'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：flow_def 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const formIdColumn = rows.find(
      (row) => String(row.column_name ?? Object.values(row)[0]).toLowerCase() === 'form_id',
    );
    const nullable = String(formIdColumn?.is_nullable ?? Object.values(formIdColumn ?? {})[1] ?? '').toUpperCase();
    if (formIdColumn && nullable === 'NO') {
      await realm.query('ALTER TABLE `flow_def` MODIFY COLUMN `form_id` BIGINT NULL');
      this.app.logger.info('[bootstrap] migrated flow_def.form_id to nullable');
    }
  }

  /**
   * 旧开发库的 sys_user_setting 由 #21 创建（无桌面分组列），realm.sync 不会改动已存在的表；
   * 这里幂等补齐 #46 新增的桌面分组 JSON 列（旧数据读取时回退为空分组列表）。
   */
  private async ensureLegacySettingsColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_user_setting'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：sys_user_setting 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const existing = new Set(rows.map((row) => String(Object.values(row)[0]).toLowerCase()));
    const additions: string[] = [];
    if (!existing.has('desktop_groups')) additions.push('ADD COLUMN `desktop_groups` JSON NULL');
    if (!existing.has('desktop_custom_order')) additions.push('ADD COLUMN `desktop_custom_order` JSON NULL');
    if (additions.length > 0) {
      await realm.query(`ALTER TABLE \`sys_user_setting\` ${additions.join(', ')}`);
      this.app.logger.info('[bootstrap] added missing sys_user_setting columns: %s', additions.join(', '));
    }
  }

  /**
   * 旧开发库的 sys_menu 由早期版本创建（无 icon_type 列），realm.sync 不会改动已存在的表；
   * 这里幂等补齐图标来源类型列（默认 text，旧菜单/内置菜单均按文字图标兼容）。
   */
  private async ensureLegacyMenuColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_menu'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：sys_menu 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const existing = new Set(rows.map((row) => String(Object.values(row)[0]).toLowerCase()));
    if (!existing.has('icon_type')) {
      await realm.query("ALTER TABLE `sys_menu` ADD COLUMN `icon_type` VARCHAR(16) NOT NULL DEFAULT 'text'");
      this.app.logger.info('[bootstrap] added missing sys_menu column: icon_type');
    }
  }

  /**
   * 旧开发库的 sys_button 由 v1 创建（仅 id/menu_id/name/code/is_default/时间戳），
   * realm.sync 不会改动已存在的表；这里幂等补齐按钮定义目录新列（ADR-0009），
   * 允许 menu_id 为空（全局目录按钮），并把 v1 默认按钮迁移为内置标准按钮
   * （保留原 id/code/授权关系）。
   */
  private async ensureLegacyButtonColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_button'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：sys_button 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const columns = new Map<string, string>();
    for (const row of rows) {
      const name = String(row.column_name ?? Object.values(row)[0]).toLowerCase();
      const nullable = String(row.is_nullable ?? Object.values(row)[1] ?? '').toUpperCase();
      columns.set(name, nullable);
    }
    const additions: string[] = [];
    const catalogColumns: Array<[string, string]> = [
      ['icon', "ADD COLUMN `icon` VARCHAR(64) NOT NULL DEFAULT ''"],
      ['category', "ADD COLUMN `category` VARCHAR(16) NOT NULL DEFAULT 'menu'"],
      ['position', "ADD COLUMN `position` VARCHAR(16) NOT NULL DEFAULT 'toolbar'"],
      ['visible', 'ADD COLUMN `visible` TINYINT(1) NOT NULL DEFAULT 1'],
      ['type', "ADD COLUMN `type` VARCHAR(16) NOT NULL DEFAULT 'custom'"],
      ['builtin', 'ADD COLUMN `builtin` TINYINT(1) NOT NULL DEFAULT 0'],
      ['script', 'ADD COLUMN `script` TEXT NULL'],
      ['sort', 'ADD COLUMN `sort` INT NOT NULL DEFAULT 0'],
    ];
    let addedCatalogColumn = false;
    for (const [name, ddl] of catalogColumns) {
      if (!columns.has(name)) {
        additions.push(ddl);
        addedCatalogColumn = true;
      }
    }
    if (columns.has('menu_id') && columns.get('menu_id') === 'NO') {
      additions.push('MODIFY COLUMN `menu_id` BIGINT NULL');
    }
    if (additions.length > 0) {
      await realm.query(`ALTER TABLE \`sys_button\` ${additions.join(', ')}`);
      this.app.logger.info('[bootstrap] migrated sys_button columns: %s', additions.join(', '));
    }
    if (addedCatalogColumn) {
      // v1 默认按钮（is_default=1）升格为内置标准按钮，并按动作补默认图标/所属/位置/排序
      await realm.query(`UPDATE \`sys_button\` SET \`type\` = 'standard', \`builtin\` = 1 WHERE \`is_default\` = 1`);
      await realm.query(
        `UPDATE \`sys_button\` SET
           \`icon\` = CASE
             WHEN \`code\` LIKE 'menu:%:add' THEN 'Plus'
             WHEN \`code\` LIKE 'menu:%:edit' THEN 'Edit'
             WHEN \`code\` LIKE 'menu:%:delete' THEN 'Delete'
             WHEN \`code\` LIKE 'menu:%:submit' THEN 'Promotion'
             ELSE \`icon\` END,
           \`category\` = CASE
             WHEN \`code\` LIKE 'menu:%:submit' THEN 'form'
             WHEN \`code\` LIKE 'menu:%:add' OR \`code\` LIKE 'menu:%:edit' OR \`code\` LIKE 'menu:%:delete' THEN 'view'
             ELSE \`category\` END,
           \`position\` = CASE
             WHEN \`code\` LIKE 'menu:%:add' THEN 'toolbar'
             WHEN \`code\` LIKE 'menu:%:edit' OR \`code\` LIKE 'menu:%:delete' THEN 'row'
             WHEN \`code\` LIKE 'menu:%:submit' THEN 'formFooter'
             ELSE \`position\` END,
           \`sort\` = CASE
             WHEN \`code\` LIKE 'menu:%:add' THEN 10
             WHEN \`code\` LIKE 'menu:%:edit' THEN 20
             WHEN \`code\` LIKE 'menu:%:delete' THEN 30
             WHEN \`code\` LIKE 'menu:%:submit' THEN 110
             ELSE \`sort\` END
         WHERE \`is_default\` = 1`,
      );
    }
  }

  /**
   * 旧开发库的 sys_role_button 只有 role_id/button_id；realm.sync 不会改已存在的表，
   * 这里幂等补齐按钮配置授权列 config_id（旧行保持为空，由启动迁移映射到按钮配置）。
   */
  private async ensureLegacyRoleButtonColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_role_button'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：sys_role_button 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const existing = new Set(rows.map((row) => String(Object.values(row)[0]).toLowerCase()));
    if (!existing.has('config_id')) {
      await realm.query('ALTER TABLE `sys_role_button` ADD COLUMN `config_id` BIGINT NULL');
      this.app.logger.info('[bootstrap] added missing sys_role_button column: config_id');
    }
  }

  /**
   * 旧开发库的 sys_file 无删除审计列（deleted_by/deleted_at，票 #55 回收站），且 folder_id 为 NOT NULL；
   * realm.sync 不会修改已存在的表，这里幂等补齐删除审计列、放开 folder_id 可空（null = 根目录），
   * 并以历史软删文件的上传人/updated_at 回填删除人/删除时间（sys_file 无 updated_by 列）。
   */
  private async ensureLegacyFileColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS is_nullable
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_file'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：sys_file 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const columns = new Map<string, string>();
    for (const row of rows) {
      const name = String(row.column_name ?? Object.values(row)[0]).toLowerCase();
      const nullable = String(row.is_nullable ?? Object.values(row)[1] ?? '').toUpperCase();
      columns.set(name, nullable);
    }
    const additions: string[] = [];
    if (!columns.has('deleted_by')) additions.push('ADD COLUMN `deleted_by` BIGINT NULL');
    if (!columns.has('deleted_at')) additions.push('ADD COLUMN `deleted_at` DATETIME NULL');
    if (columns.has('folder_id') && columns.get('folder_id') === 'NO') {
      additions.push('MODIFY COLUMN `folder_id` BIGINT NULL');
    }
    if (additions.length > 0) {
      await realm.query(`ALTER TABLE \`sys_file\` ${additions.join(', ')}`);
      this.app.logger.info('[bootstrap] migrated sys_file columns: %s', additions.join(', '));
    }
    await realm.query(
      `UPDATE \`sys_file\` SET \`deleted_by\` = \`uploader_id\`, \`deleted_at\` = \`updated_at\`
       WHERE \`is_deleted\` = 1 AND \`deleted_by\` IS NULL`,
    );
  }

  /**
   * 旧开发库的 sys_deploy_server 无主机指纹列（ADR-0021 TOFU）：
   * realm.sync 不会修改已存在的表，这里幂等补齐 host_key_fingerprint VARCHAR(128) NULL（空 = 尚未学习）。
   */
  private async ensureLegacyDeployServerColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const result = (await realm.query(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sys_deploy_server'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(result) ? result : (result?.rows ?? []);
    if (rows.length === 0) {
      // 空库：sys_deploy_server 尚不存在，稍后由 realm.sync 按模型完整建表
      return;
    }
    const existing = new Set(rows.map((row) => String(Object.values(row)[0]).toLowerCase()));
    if (!existing.has('host_key_fingerprint')) {
      await realm.query('ALTER TABLE `sys_deploy_server` ADD COLUMN `host_key_fingerprint` VARCHAR(128) NULL');
      this.app.logger.info('[bootstrap] added missing sys_deploy_server column: host_key_fingerprint');
    }
  }

  /**
   * 旧库补齐软删除审计列（ADR-0019）：
   * - sys_user/sys_role/sys_dept/sys_menu/sys_file_folder 增加 is_deleted/deleted_by/deleted_at（默认未删除）；
   * - form_def/view_def/flow_def/dashboard_def 增加 deleted_by/deleted_at；
   * - 存量已软删定义以 updated_at 近似回填 deleted_at（deleted_by 无法追溯保持空）。
   */
  private async ensureLegacySoftDeleteColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const targets: Array<{ table: string; addFlag: boolean; backfill: boolean }> = [
      { table: 'sys_user', addFlag: true, backfill: false },
      { table: 'sys_role', addFlag: true, backfill: false },
      { table: 'sys_dept', addFlag: true, backfill: false },
      { table: 'sys_menu', addFlag: true, backfill: false },
      { table: 'sys_file_folder', addFlag: true, backfill: false },
      { table: 'form_def', addFlag: false, backfill: true },
      { table: 'view_def', addFlag: false, backfill: true },
      { table: 'flow_def', addFlag: false, backfill: true },
      { table: 'dashboard_def', addFlag: false, backfill: true },
    ];
    for (const target of targets) {
      const result = (await realm.query(
        `SELECT COLUMN_NAME AS column_name, COLUMN_DEFAULT AS column_default
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${target.table}'`,
      )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
      const rows = Array.isArray(result) ? result : (result?.rows ?? []);
      if (rows.length === 0) {
        continue;
      }
      const columnMeta = new Map<string, unknown>();
      for (const row of rows) {
        const name = String(row.column_name ?? Object.values(row)[0]).toLowerCase();
        columnMeta.set(name, row.column_default ?? Object.values(row)[1] ?? null);
      }
      const additions: string[] = [];
      if (target.addFlag && !columnMeta.has('is_deleted')) {
        additions.push('ADD COLUMN `is_deleted` TINYINT(1) NOT NULL DEFAULT 0');
      } else if (
        target.addFlag &&
        columnMeta.has('is_deleted') &&
        (columnMeta.get('is_deleted') === null || columnMeta.get('is_deleted') === undefined)
      ) {
        additions.push('MODIFY COLUMN `is_deleted` TINYINT(1) NOT NULL DEFAULT 0');
      }
      if (!columnMeta.has('deleted_by')) additions.push('ADD COLUMN `deleted_by` BIGINT NULL');
      if (!columnMeta.has('deleted_at')) additions.push('ADD COLUMN `deleted_at` DATETIME NULL');
      if (additions.length > 0) {
        await realm.query(`ALTER TABLE \`${target.table}\` ${additions.join(', ')}`);
        this.app.logger.info('[bootstrap] added soft-delete columns to %s: %s', target.table, additions.join(', '));
      }
      if (target.backfill) {
        await realm.query(
          `UPDATE \`${target.table}\` SET \`deleted_at\` = \`updated_at\` WHERE \`is_deleted\` = 1 AND \`deleted_at\` IS NULL`,
        );
      }
    }
  }

  /**
   * 数据权限开关列（票 #131）：sys_user / sys_role / sys_dept 幂等补齐 `data_permission TINYINT(1) NOT NULL DEFAULT 0`。
   * 旧库缺列时在 realm.sync 之前补列（新库由模型建表）；已存在但缺少默认值时在 sync 之后规范为默认 0；
   * 不迁移/改写任何业务数据（默认关闭）。
   */
  private async ensureLegacyDataPermissionColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const targets = ['sys_user', 'sys_role', 'sys_dept'];
    for (const table of targets) {
      const result = (await realm.query(
        `SELECT COLUMN_NAME AS column_name, COLUMN_DEFAULT AS column_default
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}'`,
      )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
      const rows = Array.isArray(result) ? result : (result?.rows ?? []);
      if (rows.length === 0) {
        // 空库：表尚不存在，稍后由 realm.sync 按模型建表
        continue;
      }
      let hasColumn = false;
      let columnDefault: unknown = null;
      for (const row of rows) {
        const name = String(row.column_name ?? Object.values(row)[0]).toLowerCase();
        if (name === 'data_permission') {
          hasColumn = true;
          columnDefault = row.column_default ?? Object.values(row)[1] ?? null;
        }
      }
      if (!hasColumn) {
        await realm.query(`ALTER TABLE \`${table}\` ADD COLUMN \`data_permission\` TINYINT(1) NOT NULL DEFAULT 0`);
        this.app.logger.info('[bootstrap] added missing %s column: data_permission', table);
      } else if (columnDefault === null || columnDefault === undefined) {
        await realm.query(`ALTER TABLE \`${table}\` MODIFY COLUMN \`data_permission\` TINYINT(1) NOT NULL DEFAULT 0`);
        this.app.logger.info('[bootstrap] normalized %s.data_permission default to 0', table);
      }
    }
  }

  /**
   * 旧开发库的业务表无删除审计列（deleted_by/deleted_at，票 #55 回收站）；业务表由表单受控 DDL 创建、
   * 不受 realm.sync 管理，这里按 form_def 枚举业务表幂等补列，并以历史软删数据的 updated_by/updated_at
   * 回填删除人/删除时间（表名来自 form_def 且经标识符白名单校验后加反引号）。
   */
  private async ensureLegacyBusinessTableColumns(realm: { query: (sql: string) => Promise<unknown> }): Promise<void> {
    const formDefResult = (await realm.query(
      `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'form_def'`,
    )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const formDefColumns = Array.isArray(formDefResult) ? formDefResult : (formDefResult?.rows ?? []);
    if (formDefColumns.length === 0) {
      // 空库：form_def 尚不存在（此时不存在任何业务表），稍后由 realm.sync 建表
      return;
    }
    const formsResult = (await realm.query('SELECT `table_name` AS table_name FROM `form_def`')) as
      { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const formRows = Array.isArray(formsResult) ? formsResult : (formsResult?.rows ?? []);
    const tableNames: string[] = [];
    for (const row of formRows) {
      const tableName = String(row.table_name ?? Object.values(row)[0] ?? '').toLowerCase();
      if (IDENTIFIER_PATTERN.test(tableName) && !tableNames.includes(tableName)) {
        tableNames.push(tableName);
      }
    }
    for (const tableName of tableNames) {
      const columnResult = (await realm.query(
        `SELECT COLUMN_NAME AS column_name
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${tableName}'`,
      )) as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
      const columns = Array.isArray(columnResult) ? columnResult : (columnResult?.rows ?? []);
      if (columns.length === 0) {
        continue;
      }
      const existing = new Set(columns.map((row) => String(row.column_name ?? Object.values(row)[0]).toLowerCase()));
      const additions: string[] = [];
      if (!existing.has('deleted_by')) additions.push('ADD COLUMN `deleted_by` BIGINT NULL');
      if (!existing.has('deleted_at')) additions.push('ADD COLUMN `deleted_at` DATETIME NULL');
      if (additions.length > 0) {
        await realm.query(`ALTER TABLE \`${tableName}\` ${additions.join(', ')}`);
        this.app.logger.info('[bootstrap] migrated business table %s columns: %s', tableName, additions.join(', '));
      }
      if (existing.has('is_deleted') && existing.has('updated_by') && existing.has('updated_at')) {
        await realm.query(
          `UPDATE \`${tableName}\` SET \`deleted_by\` = \`updated_by\`, \`deleted_at\` = \`updated_at\`
           WHERE \`is_deleted\` = 1 AND \`deleted_by\` IS NULL`,
        );
      }
    }
  }

  private async seedAdminUser(): Promise<void> {
    const userCount = await SysUser.count();
    if (userCount === 0) {
      await SysUser.create({
        username: DEFAULT_ADMIN_USERNAME,
        name: '超级管理员',
        passwordHash: await hash(DEFAULT_ADMIN_PASSWORD, BCRYPT_ROUNDS),
        status: 'enabled',
        dataPermission: false,
        isBuiltin: true,
        isDeleted: false,
      });
      this.app.logger.info('[bootstrap] seeded built-in super admin "%s"', DEFAULT_ADMIN_USERNAME);
    }
  }

  /** 种子默认部门「总部」（仅 sys_dept 为空时），并让尚未分配部门的 admin 归属「总部」 */
  private async seedDefaultDept(): Promise<void> {
    const depts = await SysDept.find();
    let root = depts.find((dept) => dept.name === DEFAULT_DEPT_NAME && (dept.parentId ?? null) === null);
    if (depts.length === 0) {
      root = await SysDept.create({
        name: DEFAULT_DEPT_NAME,
        parentId: null,
        sort: 10,
        leaderId: null,
        dataPermission: false,
        isDeleted: false,
      });
      this.app.logger.info('[bootstrap] seeded default department "%s"', DEFAULT_DEPT_NAME);
    }
    const admin = await SysUser.findOne({ username: DEFAULT_ADMIN_USERNAME });
    if (admin && (admin.deptId === null || admin.deptId === undefined)) {
      const target = root ?? (await SysDept.find()).find((dept) => dept.name === DEFAULT_DEPT_NAME);
      if (target) {
        await SysUser.update({ id: admin.id }, { deptId: Number(target.id) });
      }
    }
    // 确保内置 admin 的 sys_user_dept 关系与默认部门保持一致（空库首次启动时 admin 关系尚未存在）
    if (admin) {
      const adminLinks = await SysUserDept.find({ userId: Number(admin.id) });
      if (adminLinks.length === 0) {
        const fresh = await SysUser.findOne({ id: Number(admin.id) });
        if (fresh && fresh.deptId !== null && fresh.deptId !== undefined) {
          await SysUserDept.create({ userId: Number(fresh.id), deptId: Number(fresh.deptId), isPrimary: true });
        }
      }
    }
  }

  /**
   * 幂等迁移旧数据 sys_user.dept_id → 用户-部门关系（sys_user_dept，作为主部门）：
   * 对尚未有任何部门关系记录且 dept_id 非空的用户插入一行 is_primary = 1；重复启动不重复插入。
   * 必须在 realm.sync 建表与 seedDefaultDept 之后执行（保证 admin 的默认部门也被迁移）。
   */
  private async migrateLegacyUserDepts(): Promise<void> {
    const users = await SysUser.find();
    const links = await SysUserDept.find();
    const migrated = new Set<number>();
    for (const link of links) {
      migrated.add(Number(link.userId));
    }
    let count = 0;
    for (const user of users) {
      const userId = Number(user.id);
      if (migrated.has(userId) || user.deptId === null || user.deptId === undefined) {
        continue;
      }
      await SysUserDept.create({ userId, deptId: Number(user.deptId), isPrimary: true });
      count += 1;
    }
    if (count > 0) {
      this.app.logger.info('[bootstrap] migrated %d legacy user department relation(s)', count);
    }
  }

  /**
   * 幂等迁移旧数据 sys_dept.leader_id → 部门-负责人关系（sys_dept_leader）：
   * 对尚无任何负责人关系记录且 leader_id 非空的部门插入一行；重复启动不重复插入。
   */
  private async migrateLegacyDeptLeaders(): Promise<void> {
    const depts = await SysDept.find();
    const links = await SysDeptLeader.find();
    const migrated = new Set<number>();
    for (const link of links) {
      migrated.add(Number(link.deptId));
    }
    let count = 0;
    for (const dept of depts) {
      const deptId = Number(dept.id);
      if (migrated.has(deptId) || dept.leaderId === null || dept.leaderId === undefined) {
        continue;
      }
      await SysDeptLeader.create({ deptId, userId: Number(dept.leaderId) });
      count += 1;
    }
    if (count > 0) {
      this.app.logger.info('[bootstrap] migrated %d legacy department leader relation(s)', count);
    }
  }

  /** 幂等种子文件归档根文件夹「系统文件」「业务文件」（ADR-0007；只读归档根） */
  private async seedFileRootFolders(): Promise<void> {
    const folders = await SysFileFolder.find();
    const roots = folders.filter((folder) => folder.parentId === null || folder.parentId === undefined);
    const ensure = async (kind: 'system' | 'business', name: string, sort: number): Promise<void> => {
      if (roots.some((folder) => folder.kind === kind && folder.name === name)) {
        return;
      }
      await SysFileFolder.create({ name, parentId: null, kind, sort, isDeleted: false });
      this.app.logger.info('[bootstrap] seeded file root folder "%s"', name);
    };
    await ensure('system', SYSTEM_ROOT_FOLDER, 10);
    await ensure('business', BUSINESS_ROOT_FOLDER, 20);
  }

  /**
   * 幂等种子内置按钮定义：
   * - 16 个标准按钮常量（code `action:<动作键>`，ADR-0011 代码常量，不再作为可管理目录实体）；
   * - 内置应用固定按钮独有的按钮定义（code `app:<动作键>`，供内置应用固定按钮配置引用）。
   * 按 code 补齐缺失项，已存在的不覆盖。
   */
  private async seedBuiltinButtons(): Promise<void> {
    const existing = await SysButton.find();
    const existingCodes = new Set(existing.map((button) => button.code));
    const seeds = [
      ...STANDARD_BUTTONS.map((button) => ({ ...button })),
      ...BUILTIN_APP_ONLY_BUTTON_DEFS.map((button) => ({ ...button })),
    ];
    let seeded = 0;
    for (const builtin of seeds) {
      if (existingCodes.has(builtin.code)) {
        continue;
      }
      await SysButton.create({
        menuId: null,
        name: builtin.name,
        code: builtin.code,
        isDefault: false,
        icon: builtin.icon,
        category: builtin.category,
        position: builtin.position,
        visible: true,
        type: 'standard',
        builtin: true,
        script: null,
        sort: builtin.sort,
      });
      seeded += 1;
    }
    if (seeded > 0) {
      this.app.logger.info('[bootstrap] seeded %d built-in button(s)', seeded);
    }
  }

  /**
   * 幂等迁移 v1 菜单默认按钮为「默认按钮配置 + 内置按钮定义」（ADR-0009）：
   * 表单类菜单带入 提交/保存/保存草稿，视图类菜单带入 新增/编辑/删除/查看；
   * 已有按钮配置的菜单不覆盖；旧库同名 v1 默认按钮（如已改名）的名称保留为本地名称。
   */
  private async seedLegacyMenuButtonConfigs(): Promise<void> {
    const buttons = await SysButton.find();
    const defByCode = new Map(buttons.map((button) => [button.code, button]));
    const menus = await SysMenu.find();
    const configs = await SysMenuButton.find({ ownerType: 'menu' });
    const configuredOwners = new Set(configs.map((config) => Number(config.ownerId)));
    let migrated = 0;
    for (const menu of menus) {
      if (menu.isBuiltin) {
        continue;
      }
      if (menu.contentType !== 'form' && menu.contentType !== 'view') {
        continue;
      }
      const menuId = Number(menu.id);
      if (configuredOwners.has(menuId)) {
        continue;
      }
      const actions = MENU_DEFAULT_BUTTON_ACTIONS[menu.contentType];
      let index = 0;
      for (const action of actions) {
        index += 1;
        const def = defByCode.get(`action:${action}`);
        if (!def) {
          continue;
        }
        const legacy = buttons.find(
          (button) =>
            button.isDefault &&
            button.menuId !== null &&
            Number(button.menuId) === menuId &&
            button.code === `menu:${menuId}:${action}`,
        );
        await SysMenuButton.create({
          ownerType: 'menu',
          ownerId: menuId,
          buttonId: Number(def.id),
          label: legacy ? legacy.name : null,
          icon: null,
          position: null,
          visible: true,
          sort: index * 10,
        });
        migrated += 1;
      }
    }
    if (migrated > 0) {
      this.app.logger.info('[bootstrap] migrated %d legacy menu button config(s)', migrated);
    }
  }

  /**
   * 按 code 幂等补齐内置菜单：缺失才创建；
   * 改名迁移（#38）：内置菜单名称仍为旧默认名时更新为新默认名（如 flow-center「流程中心」→「工作台」），
   * 管理员自定义过的名称（非旧默认名）保持不变。
   * 图标迁移（#76）：内置菜单图标仍为旧默认 emoji/Element 种子时升级为扁平彩色图标（iconType=svg），
   * 管理员自定义过的图标（非旧默认值）保持不变；迁移幂等（升级后不再匹配旧默认值）。
   */
  private async seedBuiltinMenus(): Promise<void> {
    const existing = await SysMenu.find();
    const existingByCode = new Map(
      existing.filter((menu) => menu.code).map((menu) => [menu.code as string, menu] as const),
    );
    let seeded = 0;
    let renamed = 0;
    let iconMigrated = 0;
    for (const builtin of BUILTIN_MENUS) {
      const current = existingByCode.get(builtin.code);
      if (current) {
        const legacyName = LEGACY_BUILTIN_MENU_NAMES[builtin.code];
        if (legacyName !== undefined && current.name === legacyName && current.name !== builtin.name) {
          await SysMenu.update({ id: current.id }, { name: builtin.name });
          renamed += 1;
        }
        const legacyIcon = LEGACY_BUILTIN_MENU_ICONS[builtin.code];
        const nextIconType = builtin.iconType ?? 'text';
        if (
          legacyIcon !== undefined &&
          current.icon === legacyIcon.icon &&
          (current.iconType || 'text') === legacyIcon.iconType &&
          (current.icon !== builtin.icon || (current.iconType || 'text') !== nextIconType)
        ) {
          await SysMenu.update({ id: current.id }, { icon: builtin.icon, iconType: nextIconType });
          iconMigrated += 1;
        }
        continue;
      }
      await SysMenu.create({
        name: builtin.name,
        icon: builtin.icon,
        iconType: builtin.iconType ?? 'text',
        sort: builtin.sort,
        contentType: 'builtin',
        target: null,
        code: builtin.code,
        isBuiltin: true,
        isDeleted: false,
      });
      seeded += 1;
    }
    if (seeded > 0) {
      this.app.logger.info('[bootstrap] seeded %d built-in menu(s)', seeded);
    }
    if (renamed > 0) {
      this.app.logger.info('[bootstrap] renamed %d built-in menu(s)', renamed);
    }
    if (iconMigrated > 0) {
      this.app.logger.info('[bootstrap] migrated %d built-in menu icon(s) to flat svg', iconMigrated);
    }
  }

  /**
   * 幂等清理已移除的内置菜单（v3 移除「按钮管理」）：
   * 清理旧库残留的菜单行，以及其菜单按钮配置、v1 菜单内按钮与角色对这些菜单/配置/按钮的授权关系；
   * 全局标准按钮定义与其它菜单数据不受影响。
   */
  private async cleanupRemovedBuiltinMenus(): Promise<void> {
    let removed = 0;
    for (const code of REMOVED_BUILTIN_MENU_CODES) {
      const menu = await SysMenu.findOne({ code });
      if (!menu) {
        continue;
      }
      const menuId = Number(menu.id);
      const menuConfigs = await SysMenuButton.find({ ownerType: 'menu', ownerId: menuId });
      const menuButtons = await SysButton.find({ menuId });
      const removedConfigIds = new Set<number>(menuConfigs.map((config) => Number(config.id)));
      for (const button of menuButtons) {
        const buttonConfigs = await SysMenuButton.find({ buttonId: Number(button.id) });
        for (const config of buttonConfigs) {
          removedConfigIds.add(Number(config.id));
        }
        await SysRoleButton.remove({ buttonId: Number(button.id) }, true);
      }
      for (const configId of removedConfigIds) {
        await SysRoleButton.remove({ configId }, true);
      }
      await SysMenuButton.remove({ ownerType: 'menu', ownerId: menuId }, true);
      await SysRoleMenu.remove({ menuId }, true);
      for (const button of menuButtons) {
        await SysMenuButton.remove({ buttonId: Number(button.id) }, true);
      }
      await SysButton.remove({ menuId }, true);
      await menu.remove(true);
      removed += 1;
    }
    if (removed > 0) {
      this.app.logger.info('[bootstrap] removed %d retired built-in menu(s)', removed);
    }
  }
}

/**
 * 票 #101：在已启动的 Egg 应用进程内重新执行一次启动期 schema 对齐/幂等种子迁移。
 * 覆盖导入（DROP 用户表 + 导入 dump）后调用，使当前进程内模型与数据库结构重新对齐。
 *
 * 传入 refreshModelSchema=true 时先清除 Leoric 模型静态 schema 缓存（synchronized 标记），
 * 使进程内重新 boot 与全新进程启动一致：realm.sync 会重新读取 information_schema 并创建缺失表。
 */
export async function runAppBootstrap(app: Application, options: { refreshModelSchema?: boolean } = {}): Promise<void> {
  if (options.refreshModelSchema) {
    const register = app.leoricRegister as unknown as {
      realmMap?: Map<string, { models?: Record<string, unknown> }>;
    };
    for (const realm of register.realmMap?.values() ?? []) {
      for (const model of Object.values(realm.models ?? {})) {
        if (!model || typeof model !== 'object') continue;
        for (const sym of Object.getOwnPropertySymbols(model)) {
          if (sym.description === 'leoric#synchronized') {
            delete (model as Record<symbol, unknown>)[sym];
          }
        }
      }
    }
  }
  const boot = new AppBootstrap(app);
  await boot.willReady();
}
