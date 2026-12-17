import { AccessLevel, Inject, SingletonProto } from 'egg';
import { formatCompactDate } from '../lib/time.ts';
import { FormDef } from '../model/FormDef.ts';

interface RawResult {
  rows?: Record<string, unknown>[];
  insertId?: number | string;
  affectedRows?: number;
}

/** 流水号每日序号最小补零位数（超过 9999 时自然进位为更多位，仍保持递增与唯一） */
const SERIAL_SEQ_PAD = 4;

/**
 * 流水号服务：新增记录时生成「前缀 + 日期(YYYYMMDD) + 当日补零序号」，同表单内唯一。
 * 序号计数器存放在元数据表 `serial_counter`（按 表单 + 字段 + 日期 唯一），
 * 使用 MySQL `LAST_INSERT_ID(expr)` + `ON DUPLICATE KEY UPDATE` 单语句原子自增，并发安全。
 */
@SingletonProto({ accessLevel: AccessLevel.PUBLIC })
export class SerialService {
  @Inject()
  private readonly FormDef: typeof FormDef;

  /** 幂等创建流水号计数器元数据表（存在则跳过） */
  async ensureCounterTable(): Promise<void> {
    await this.query(
      'CREATE TABLE IF NOT EXISTS `serial_counter` (' +
        '`form_id` BIGINT NOT NULL, ' +
        '`field_name` VARCHAR(64) NOT NULL, ' +
        '`counter_date` VARCHAR(8) NOT NULL, ' +
        '`current_value` BIGINT NOT NULL, ' +
        '`created_at` DATETIME NOT NULL, ' +
        '`updated_at` DATETIME NOT NULL, ' +
        'PRIMARY KEY (`form_id`, `field_name`, `counter_date`)' +
        ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci',
    );
  }

  /**
   * 生成流水号：前缀 + YYYYMMDD + 当日序号（至少 4 位补零）。
   * 计数器按（表单 id、字段列名、日期）独立递增；并发调用由数据库行锁 + 原子自增保证不重号。
   */
  async generateSerial(formId: number, fieldName: string, prefix: string, now: Date = new Date()): Promise<string> {
    await this.ensureCounterTable();
    const counterDate = formatCompactDate(now);
    const result = await this.query(
      'INSERT INTO `serial_counter` (`form_id`, `field_name`, `counter_date`, `current_value`, `created_at`, `updated_at`) ' +
        'VALUES (?, ?, ?, LAST_INSERT_ID(1), NOW(), NOW()) ' +
        'ON DUPLICATE KEY UPDATE `current_value` = LAST_INSERT_ID(`current_value` + 1), `updated_at` = NOW()',
      [formId, fieldName, counterDate],
    );
    const current = Number(result.insertId);
    if (!Number.isInteger(current) || current <= 0) {
      throw new Error('生成流水号失败：未获取到当日序号');
    }
    return `${prefix}${counterDate}${String(current).padStart(SERIAL_SEQ_PAD, '0')}`;
  }

  private async query(sql: string, params: unknown[] = []): Promise<RawResult> {
    const rawQuery = this.FormDef.query.bind(this.FormDef) as (
      query: string,
      values?: unknown[],
      options?: { model?: unknown },
    ) => Promise<unknown>;
    // model: null 关闭 Leoric 的行实例化，直接拿到驱动结果（affectedRows / insertId / rows）
    const result = (await rawQuery(sql, params, { model: null })) as RawResult;
    return result ?? {};
  }
}
