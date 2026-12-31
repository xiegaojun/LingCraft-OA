import { pinyin } from 'pinyin-pro';

const HAN_PATTERN = /[\u3400-\u4dbf\u4e00-\u9fff]/;

/**
 * 姓名 → 账号拼音：汉字转全拼小写无声调（如「张三」→ zhangsan），非汉字跳过。
 * 仅用于用户管理新增用户时自动填充账号（账号未被手动修改时联动）。
 */
export function nameToPinyin(name: string): string {
  let result = '';
  for (const char of name) {
    if (!HAN_PATTERN.test(char)) {
      continue;
    }
    const syllables = pinyin(char, { toneType: 'none', type: 'array' });
    result += syllables.join('');
  }
  return result.toLowerCase();
}
