import type { MockApplication } from '@eggjs/mock';
import { executeSql, queryRows } from './database.ts';

/**
 * 读取按钮定义只读目录（`GET /api/buttons/catalog`，仅需登录）：
 * 替代已移除的旧按钮目录列表接口 `GET /api/buttons`，返回标准按钮定义、旧 v1 默认按钮与未清理的旧自定义按钮定义
 * （不含内置应用专属定义 `app:*` 与内联自定义按钮内部定义行 `custom:view|form:*`）。
 */
export async function fetchButtonDefinitions<T = Record<string, unknown>>(
  app: MockApplication,
  token: string,
): Promise<T[]> {
  const res = await app.httpRequest().get('/api/buttons/catalog').set('Authorization', `Bearer ${token}`);
  if (res.status !== 200) {
    throw new Error(`GET /api/buttons/catalog failed: ${res.status}`);
  }
  return (res.body.data as { buttons: T[] }).buttons;
}

/** 旧按钮目录（sys_button）夹具入参（v3 起不再有全局按钮目录管理接口，旧数据只读兼容） */
export interface LegacyButtonInput {
  menuId?: number | null;
  name: string;
  code: string;
  icon?: string;
  category?: 'form' | 'view' | 'flow' | 'menu';
  position?: 'toolbar' | 'row' | 'formFooter' | 'formInline' | 'flowAction';
  visible?: boolean;
  type?: 'standard' | 'custom';
  builtin?: boolean;
  script?: string | null;
  sort?: number;
  isDefault?: boolean;
}

/** 夹具：直接写入旧按钮目录（sys_button）一行，返回按钮定义 id（仅用于旧数据兼容场景准备） */
export async function insertLegacyButton(input: LegacyButtonInput): Promise<number> {
  await executeSql(
    `INSERT INTO sys_button (menu_id, name, code, is_default, icon, category, position, visible, type, builtin, script, sort, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [
      input.menuId ?? null,
      input.name,
      input.code,
      input.isDefault ? 1 : 0,
      input.icon ?? '',
      input.category ?? 'view',
      input.position ?? 'toolbar',
      input.visible === false ? 0 : 1,
      input.type ?? 'custom',
      input.builtin ? 1 : 0,
      input.script ?? null,
      input.sort ?? 0,
    ],
  );
  const rows = await queryRows<{ id: number }>('SELECT id FROM sys_button WHERE code = ? ORDER BY id DESC LIMIT 1', [
    input.code,
  ]);
  return Number(rows[0].id);
}

/** 旧按钮配置（sys_menu_button）夹具入参 */
export interface LegacyButtonConfigInput {
  ownerType?: 'menu' | 'form' | 'view' | 'flow';
  ownerId: number;
  buttonId: number;
  label?: string | null;
  icon?: string | null;
  position?: string | null;
  visible?: boolean;
  sort?: number;
}

/** 夹具：直接写入旧按钮配置（sys_menu_button）一行，返回按钮配置 id */
export async function insertLegacyButtonConfig(input: LegacyButtonConfigInput): Promise<number> {
  const ownerType = input.ownerType ?? 'menu';
  await executeSql(
    `INSERT INTO sys_menu_button (owner_type, owner_id, button_id, label, icon, position, visible, sort, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
    [
      ownerType,
      input.ownerId,
      input.buttonId,
      input.label ?? null,
      input.icon ?? null,
      input.position ?? null,
      input.visible === false ? 0 : 1,
      input.sort ?? 0,
    ],
  );
  const rows = await queryRows<{ id: number }>(
    'SELECT id FROM sys_menu_button WHERE owner_type = ? AND owner_id = ? AND button_id = ? ORDER BY id DESC LIMIT 1',
    [ownerType, input.ownerId, input.buttonId],
  );
  return Number(rows[0].id);
}
