#!/usr/bin/env node
/**
 * 安装轻量 pre-commit 钩子（秒级机械检查，不连 MySQL、不跑全量测试）：
 * - check-deploy-files（deploy 零 CR / sudoers 零通配符）与 CSS 令牌检查
 * - 对暂存的 JS/TS/Vue 文件跑 eslint
 * 已有非本工具管理的 pre-commit 时不覆盖（--force 可覆盖）；非 git 环境静默跳过，不阻塞 pnpm install。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MARKER = '# managed-by: lingcraft-install-git-hooks';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');

const HOOK_CONTENT = `#!/usr/bin/env bash
${MARKER}
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
node scripts/check-deploy-files.mjs
node scripts/check-css-tokens.mjs
files=()
while IFS= read -r -d '' f; do
  [ -f "$f" ] && files+=("$f")
done < <(git diff --cached --name-only --diff-filter=ACMR -z -- '*.js' '*.mjs' '*.ts' '*.tsx' '*.vue')
if [ "\${#files[@]}" -gt 0 ]; then
  pnpm exec eslint --no-warn-ignored "\${files[@]}"
fi
`;

try {
  const hooksDir = path.resolve(
    repoRoot,
    execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
  );
  fs.mkdirSync(hooksDir, { recursive: true });
  const hookPath = path.join(hooksDir, 'pre-commit');
  if (fs.existsSync(hookPath)) {
    const existing = fs.readFileSync(hookPath, 'utf8');
    if (!existing.includes(MARKER) && !force) {
      console.log('[install-git-hooks] 已存在外部 pre-commit 钩子，跳过覆盖（如需替换加 --force）');
      process.exit(0);
    }
  }
  fs.writeFileSync(hookPath, HOOK_CONTENT, { encoding: 'utf8', mode: 0o755 });
  fs.chmodSync(hookPath, 0o755);
  console.log(`[install-git-hooks] 已写入 ${hookPath}`);
} catch (err) {
  console.log(`[install-git-hooks] 跳过（非 git 环境或不可用）：${err?.message || err}`);
}
