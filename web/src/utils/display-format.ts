/**
 * 展示类节点的纯格式化函数（中文大写金额、时长）：
 * 仅做确定性文本格式化，不涉及数据校验（合法性由保存时前后端 schema 校验负责）。
 */

const CN_DIGITS = '零壹贰叁肆伍陆柒捌玖';
const CN_UNITS = ['', '拾', '佰', '仟'];
const CN_BIG_UNITS = ['', '万', '亿'];

/** 四位一组的中文大写（含组内零占位），如 1001 → 壹仟零壹 */
function convertCnGroup(group: number): string {
  let result = '';
  let zeroPending = false;
  for (let position = 3; position >= 0; position -= 1) {
    const divisor = 10 ** position;
    const digit = Math.floor(group / divisor) % 10;
    if (digit === 0) {
      if (result !== '') {
        zeroPending = true;
      }
      continue;
    }
    if (zeroPending) {
      result += '零';
      zeroPending = false;
    }
    result += `${CN_DIGITS[digit]}${CN_UNITS[position]}`;
  }
  return result;
}

/** 正整数部分的中文大写（按万/亿分组并处理跨组零），0 返回空串 */
function convertCnIntegerPart(value: number): string {
  if (value <= 0) {
    return '';
  }
  const groups: number[] = [];
  let rest = value;
  while (rest > 0) {
    groups.push(rest % 10000);
    rest = Math.floor(rest / 10000);
  }
  let result = '';
  let needZero = false;
  for (let index = groups.length - 1; index >= 0; index -= 1) {
    const group = groups[index];
    if (group === 0) {
      if (result !== '') {
        needZero = true;
      }
      continue;
    }
    if (result !== '' && (needZero || group < 1000)) {
      result += '零';
    }
    result += `${convertCnGroup(group)}${CN_BIG_UNITS[index]}`;
    needZero = false;
  }
  return result;
}

/**
 * 人民币金额转中文大写：如 1234.56 → 壹仟贰佰叁拾肆元伍角陆分；1001.05 → 壹仟零壹元零伍分；
 * 0 → 零元整；负数加「负」前缀；无角分补「整」，有角无分补「整」。
 */
export function formatChineseAmount(amount: number): string {
  if (!Number.isFinite(amount)) {
    return '';
  }
  const negative = amount < 0;
  const totalCents = Math.round(Math.abs(amount) * 100);
  if (totalCents === 0) {
    return '零元整';
  }
  const integer = Math.floor(totalCents / 100);
  const jiao = Math.floor((totalCents % 100) / 10);
  const fen = totalCents % 10;
  let text = '';
  if (integer > 0) {
    text += `${convertCnIntegerPart(integer)}元`;
  }
  if (jiao === 0 && fen === 0) {
    text += '整';
  } else {
    if (jiao > 0) {
      text += `${CN_DIGITS[jiao]}角`;
    } else if (integer > 0) {
      text += '零';
    }
    if (fen > 0) {
      text += `${CN_DIGITS[fen]}分`;
    } else {
      text += '整';
    }
  }
  return negative ? `负${text}` : text;
}

/**
 * 秒数转可读时长：仅输出非零单位并以最大单位起拼接；
 * 如 90061 → 1天1小时1分1秒；3600 → 1小时；0 → 0秒；负数加「-」前缀。
 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) {
    return '';
  }
  const negative = seconds < 0;
  const total = Math.floor(Math.abs(seconds));
  if (total === 0) {
    return '0秒';
  }
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts: string[] = [];
  if (days > 0) {
    parts.push(`${days}天`);
  }
  if (hours > 0) {
    parts.push(`${hours}小时`);
  }
  if (minutes > 0) {
    parts.push(`${minutes}分`);
  }
  if (secs > 0) {
    parts.push(`${secs}秒`);
  }
  return `${negative ? '-' : ''}${parts.join('')}`;
}
