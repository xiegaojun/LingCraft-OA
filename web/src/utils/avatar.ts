/** 头像调色板：引用 --lc-avatar-1..8 语义令牌（深浅主题各自定义，白色首字母在其上清晰可读） */
const AVATAR_TOKENS = [
  '--lc-avatar-1',
  '--lc-avatar-2',
  '--lc-avatar-3',
  '--lc-avatar-4',
  '--lc-avatar-5',
  '--lc-avatar-6',
  '--lc-avatar-7',
  '--lc-avatar-8',
];

/** 姓名首字母：取去除首尾空白后的首个字符（英文转大写；空姓名回退为「?」） */
export function avatarInitial(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : '?';
}

/** 按姓名推导确定性头像背景色：同一姓名总是得到同一颜色 */
export function avatarColor(name: string): string {
  let hash = 0;
  for (const char of name.trim()) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  }
  return `var(${AVATAR_TOKENS[hash % AVATAR_TOKENS.length]})`;
}
