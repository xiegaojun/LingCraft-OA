/** 头像调色板：哑光控制台风格的低饱和色，白色首字母在其上清晰可读 */
const AVATAR_COLORS = ['#b45309', '#0f766e', '#1d4ed8', '#7c3aed', '#be123c', '#4d7c0f', '#0369a1', '#a21caf'];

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
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}
