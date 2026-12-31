const ID_CARD_PATTERN = /^\d{17}[\dXx]$/;
const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const CHECK_CODES = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];

/** 18 位身份证号国标校验（格式、出生日期与校验位；与服务端校验一致） */
export function isValidIdCard(value: string): boolean {
  const text = value.trim();
  if (!ID_CARD_PATTERN.test(text)) {
    return false;
  }
  const normalized = text.toUpperCase();
  const year = Number(normalized.slice(6, 10));
  const month = Number(normalized.slice(10, 12));
  const day = Number(normalized.slice(12, 14));
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return false;
  }
  let sum = 0;
  for (let index = 0; index < 17; index += 1) {
    sum += Number(normalized[index]) * WEIGHTS[index];
  }
  return CHECK_CODES[sum % 11] === normalized[17];
}
