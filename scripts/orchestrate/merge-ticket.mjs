#!/usr/bin/env node
/**
 * 串行合并票分支到集成分支的原子编排脚本（任一步失败立即非零退出，绝不误关 issue、绝不 push）：
 * 1. 校验当前分支与主仓工作区干净（脏工作区直接中止，防 git merge 中止后仍继续执行）
 * 2. git merge --no-ff，并用 rev-list 核验为真实双父合并提交、SHA 来自 git rev-parse 而非 stdout 猜测
 * 3. 依次执行 --check 校验命令（失败即停，不回填状态、不关票）
 * 4. 回填 implementation-status.md 并单独 git commit（保持主仓干净以便下一次合并）
 * 5. 仅当显式传 --close 且带 --ticket 时才调用 gh issue comment / close（可用 GH_BIN 指定 gh 路径）
 */
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export function parseMergeTicketArgs(argv) {
  const opts = { repo: process.cwd(), checks: [], ghRepo: 'xiegaojun/LingCraft-OA', close: false };
  const required = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} 缺少参数值`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--close') opts.close = true;
    else if (arg === '--use-current-merge') opts.useCurrentMerge = true;
    else if (arg === '--branch') opts.branch = required(i++, arg);
    else if (arg === '--base') opts.base = required(i++, arg);
    else if (arg === '--repo') opts.repo = required(i++, arg);
    else if (arg === '--message') opts.message = required(i++, arg);
    else if (arg === '--check') opts.checks.push(required(i++, arg));
    else if (arg === '--status-note') opts.statusNote = required(i++, arg);
    else if (arg === '--status-anchor') opts.statusAnchor = required(i++, arg);
    else if (arg === '--status-file') opts.statusFile = required(i++, arg);
    else if (arg === '--ticket') opts.ticket = Number(required(i++, arg));
    else if (arg === '--comment') opts.comment = required(i++, arg);
    else if (arg === '--gh-repo') opts.ghRepo = required(i++, arg);
    else throw new Error(`未知参数: ${arg}`);
  }
  if (!opts.branch || !/^[A-Za-z0-9._/-]+$/.test(opts.branch) || opts.branch.includes('..')) {
    throw new Error('必须提供合法 --branch（如 ticket/73-slug）');
  }
  if (opts.close && (!Number.isInteger(opts.ticket) || opts.ticket <= 0)) {
    throw new Error('--close 需要同时提供正整数 --ticket');
  }
  opts.repo = path.resolve(opts.repo);
  return opts;
}

const renderPlaceholders = (text, mergeSha) =>
  String(text).replaceAll('<mergeSha>', mergeSha).replaceAll('<shortSha>', mergeSha.slice(0, 7));

/** 同步等待（gh 失败重试间隔；Atomics.wait 在 Node 主线程可用） */
const sleepSync = (ms) => {
  if (!(ms > 0)) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // 极端环境下不支持 Atomics.wait 时退化为不等待，仍继续重试
  }
};

export function mergeTicket(rawOpts, { execGh = execFileSync, ghRetryDelayMs = 400 } = {}) {
  const opts = {
    ghRepo: 'xiegaojun/LingCraft-OA',
    close: false,
    ...rawOpts,
    repo: path.resolve(rawOpts.repo || process.cwd()),
    checks: rawOpts.checks || [],
  };
  const git = (args, { capture = false } = {}) =>
    execFileSync('git', args, {
      cwd: opts.repo,
      encoding: 'utf8',
      stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    });

  const currentBranch = git(['rev-parse', '--abbrev-ref', 'HEAD'], { capture: true }).trim();
  if (opts.base && currentBranch !== opts.base) {
    throw new Error(`当前分支为 ${currentBranch}，与期望集成分支 ${opts.base} 不一致，已中止`);
  }
  if (git(['status', '--porcelain'], { capture: true }).trim() !== '') {
    throw new Error('合并前主仓工作区不干净（请先提交或移走未提交改动），已中止');
  }

  const beforeHead = git(['rev-parse', 'HEAD'], { capture: true }).trim();
  if (!opts.useCurrentMerge) {
    git(['merge', '--no-ff', opts.branch, '-m', opts.message || `Merge branch '${opts.branch}'`]);
  }
  const mergeSha = git(['rev-parse', 'HEAD'], { capture: true }).trim();
  const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD'], { capture: true }).trim().split(/\s+/);
  if (opts.useCurrentMerge) {
    const branchTip = git(['rev-parse', opts.branch], { capture: true }).trim();
    if (parents.length !== 3 || parents[2] !== branchTip) {
      throw new Error(`HEAD（${mergeSha}）不是分支 ${opts.branch} 的双父合并提交，拒绝续跑`);
    }
  } else if (mergeSha === beforeHead || parents.length !== 3 || parents[1] !== beforeHead) {
    throw new Error(`合并结果不是预期的 --no-ff 合并提交（HEAD=${mergeSha}），已中止后续步骤`);
  }

  for (const cmd of opts.checks) {
    execSync(cmd, { cwd: opts.repo, stdio: 'inherit' });
  }

  let statusCommitSha = null;
  if (opts.statusNote) {
    const statusRel = opts.statusFile || 'docs/agents/implementation-status.md';
    const statusAbs = path.resolve(opts.repo, statusRel);
    if (!statusAbs.startsWith(opts.repo + path.sep) || !fs.existsSync(statusAbs)) {
      throw new Error(`状态文档不存在或越界: ${statusRel}`);
    }
    const bullet = opts.statusNote.startsWith('-') ? opts.statusNote : `- ${opts.statusNote}`;
    const line = renderPlaceholders(bullet, mergeSha).replace(/\r?\n/g, ' ');
    const original = fs.readFileSync(statusAbs, 'utf8').replace(/\r\n/g, '\n');
    const lines = original.split('\n');
    if (opts.statusAnchor) {
      const idx = lines.findIndex((l) => l.includes(opts.statusAnchor));
      if (idx === -1) throw new Error(`状态文档未找到锚点: ${opts.statusAnchor}`);
      // 锚点行仍为「待实施」时自动改为「已合并 <shortSha>」，避免状态表与合并注记不一致
      if (lines[idx].includes('待实施')) {
        lines[idx] = lines[idx].replace('待实施', `已合并 \`${mergeSha.slice(0, 7)}\``);
      }
      lines.splice(idx + 1, 0, line);
    } else {
      lines.push(line, '');
    }
    fs.writeFileSync(statusAbs, lines.join('\n'), 'utf8');
    git(['add', '--', statusRel]);
    git(['commit', '-m', `docs: record ticket merge ${mergeSha.slice(0, 7)}`]);
    statusCommitSha = git(['rev-parse', 'HEAD'], { capture: true }).trim();
  }

  if (git(['status', '--porcelain'], { capture: true }).trim() !== '') {
    throw new Error('合并收尾后工作区仍有未提交改动，未执行关票');
  }

  if (opts.close) {
    const ghBin = process.env.GH_BIN || 'gh';
    const body = renderPlaceholders(
      opts.comment ||
        `已合并到集成分支，合并提交 \`${mergeSha}\`（${mergeSha.slice(0, 7)}），状态文档已回填提交。本地提交，未 push。`,
      mergeSha,
    );
    const proxyEnv = { ...process.env, HTTPS_PROXY: process.env.HTTPS_PROXY || 'http://127.0.0.1:7890' };
    const directEnv = { ...process.env };
    if (!process.env.HTTPS_PROXY) delete directEnv.HTTPS_PROXY;
    // 奇数次走默认代理、偶数次直连：规避代理偶发 `Post https://api.github.com/graphql: EOF`
    const callGhWithRetry = (args) => {
      let lastErr;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const env = attempt % 2 === 1 ? proxyEnv : directEnv;
        try {
          execGh(ghBin, args, { stdio: 'inherit', env });
          return;
        } catch (err) {
          lastErr = err;
          if (attempt < 3) sleepSync(ghRetryDelayMs);
        }
      }
      throw lastErr;
    };
    callGhWithRetry(['issue', 'comment', String(opts.ticket), '--repo', opts.ghRepo, '--body', body]);
    callGhWithRetry(['issue', 'close', String(opts.ticket), '--repo', opts.ghRepo]);
  }

  return { ok: true, mergeSha, statusCommitSha, closedTicket: opts.close ? opts.ticket : null };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = mergeTicket(parseMergeTicketArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (err) {
    process.stderr.write(`[merge-ticket] 失败：${err?.message || err}\n`);
    process.exit(1);
  }
}
