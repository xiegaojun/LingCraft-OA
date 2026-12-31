#!/usr/bin/env node
/**
 * 部署文件机械护栏（纯文件检查，秒级完成，挂入 pnpm lint 与 pre-commit）：
 * - deploy/** 下所有文件零 CR（Linux sudoers/bash/systemd 对 CRLF 敏感）
 * - sudoers-lingcraft 非注释行零通配符、只允许固定 wrapper，不得放行任意 systemd-run / systemctl
 * - systemd 服务模板必须保留 NoNewPrivileges=false（业务进程内 lingcraft-app 需 sudo 精确 wrapper）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function checkDeployFiles(repoRoot = DEFAULT_REPO_ROOT) {
  const problems = [];
  const deployDir = path.join(repoRoot, 'deploy');

  if (!fs.existsSync(deployDir)) {
    problems.push('缺少 deploy/ 目录');
    return problems;
  }

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (fs.readFileSync(full).includes(13)) {
        problems.push(`${path.relative(repoRoot, full)} 含 CR 字节（必须 LF 行尾）`);
      }
    }
  };
  walk(deployDir);

  const sudoersPath = path.join(deployDir, 'server', 'sudoers-lingcraft');
  if (!fs.existsSync(sudoersPath)) {
    problems.push('缺少 deploy/server/sudoers-lingcraft');
  } else {
    const nonComment = fs
      .readFileSync(sudoersPath, 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    if (nonComment.includes('*')) problems.push('deploy/server/sudoers-lingcraft 非注释行含通配符 *');
    if (!nonComment.includes('lingcraft-app ALL=(root) NOPASSWD:')) {
      problems.push('sudoers 缺少 lingcraft-app 精确 NOPASSWD wrapper 授权');
    }
    if (!nonComment.includes('lingcraft-deploy ALL=(root) NOPASSWD:')) {
      problems.push('sudoers 缺少 lingcraft-deploy 精确 NOPASSWD wrapper 授权');
    }
    for (const forbidden of ['systemd-run', 'systemctl', 'bash -c', 'python', 'node -e']) {
      if (nonComment.includes(forbidden)) {
        problems.push(`sudoers 不得直接放行 ${forbidden}（只能放行固定 wrapper 脚本）`);
      }
    }
  }

  const unitTemplatePath = path.join(deployDir, 'systemd', 'lingcraft-env.service.template');
  if (fs.existsSync(unitTemplatePath)) {
    const unit = fs.readFileSync(unitTemplatePath, 'utf8');
    if (!/^NoNewPrivileges=false\s*$/m.test(unit) || /^NoNewPrivileges=true\s*$/m.test(unit)) {
      problems.push('deploy/systemd/lingcraft-env.service.template 必须设置 NoNewPrivileges=false');
    }
  }

  const gitattributesPath = path.join(repoRoot, '.gitattributes');
  const gitattributes = fs.existsSync(gitattributesPath) ? fs.readFileSync(gitattributesPath, 'utf8') : '';
  if (!/^deploy\/\*\* text eol=lf\s*$/m.test(gitattributes)) {
    problems.push('.gitattributes 缺少 deploy/** text eol=lf');
  }

  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkDeployFiles();
  if (problems.length) {
    for (const p of problems) console.error(`[check-deploy-files] ${p}`);
    process.exit(1);
  }
  console.log('[check-deploy-files] OK');
}
