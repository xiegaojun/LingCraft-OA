import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { mergeTicket } from '../orchestrate/merge-ticket.mjs';

const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../orchestrate/merge-ticket.mjs');
const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function run(cmd, args, cwd, env = {}) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-merge-ticket-'));
  tempDirs.push(dir);
  run('git', ['init', '-b', 'feat/lingcraft-oa-v1'], dir);
  run('git', ['config', 'user.email', 'test@example.com'], dir);
  run('git', ['config', 'user.name', 'Test'], dir);
  run('git', ['config', 'core.autocrlf', 'false'], dir);
  run('git', ['config', 'commit.gpgsign', 'false'], dir);
  fs.mkdirSync(path.join(dir, 'docs', 'agents'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'docs', 'agents', 'implementation-status.md'),
    '# Status\n\n| # | 状态 |\n|---|---|\n',
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'base.txt'), 'base\n', 'utf8');
  run('git', ['add', '.'], dir);
  run('git', ['commit', '-m', 'init'], dir);
  run('git', ['checkout', '-b', 'ticket/99-demo'], dir);
  fs.writeFileSync(path.join(dir, 'feature.txt'), 'feat\n', 'utf8');
  run('git', ['add', '.'], dir);
  run('git', ['commit', '-m', 'feat: demo'], dir);
  run('git', ['checkout', 'feat/lingcraft-oa-v1'], dir);

  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-gh-stub-'));
  tempDirs.push(stubDir);
  const ghLog = path.join(stubDir, 'gh-calls.jsonl');
  const ghStub = path.join(stubDir, 'gh-stub.mjs');
  fs.writeFileSync(
    ghStub,
    `import fs from 'node:fs';\nfs.appendFileSync(process.env.GH_STUB_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\n`,
    'utf8',
  );
  const ghCmd = path.join(stubDir, 'gh-stub.cmd');
  fs.writeFileSync(ghCmd, `@echo off\r\n"${process.execPath}" "${ghStub}" %*\r\n`, 'utf8');
  return { dir, ghCmd, ghLog, stubEnv: { GH_BIN: ghCmd, GH_STUB_LOG: ghLog } };
}

function runCli(dir, args, env = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 60_000,
  });
}

describe('merge-ticket.mjs 原子合并编排', () => {
  test('主仓工作区脏时直接中止：不 merge、不写状态、不调用 gh', () => {
    const { dir, ghLog, stubEnv } = makeRepo();
    fs.writeFileSync(path.join(dir, 'docs', 'agents', 'implementation-status.md'), '# dirty\n', 'utf8');
    const beforeHead = run('git', ['rev-parse', 'HEAD'], dir).trim();
    const res = runCli(dir, ['--branch', 'ticket/99-demo', '--status-note', 'x', '--ticket', '99', '--close'], stubEnv);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('工作区不干净');
    expect(run('git', ['rev-parse', 'HEAD'], dir).trim()).toBe(beforeHead);
    expect(fs.existsSync(ghLog)).toBe(false);
  });

  test('--check 失败即停：已合并但不提交状态、不关票，mergeSha 来自真实 git rev-parse', () => {
    const { dir, ghLog, stubEnv } = makeRepo();
    const res = runCli(
      dir,
      [
        '--branch',
        'ticket/99-demo',
        '--check',
        'exit 1',
        '--status-note',
        '合并提交 <shortSha>',
        '--ticket',
        '99',
        '--close',
      ],
      stubEnv,
    );
    expect(res.status).toBe(1);
    const statusText = fs.readFileSync(path.join(dir, 'docs', 'agents', 'implementation-status.md'), 'utf8');
    expect(statusText).not.toContain('合并提交');
    expect(fs.existsSync(ghLog)).toBe(false);
    const parents = run('git', ['rev-list', '--parents', '-n', '1', 'HEAD'], dir).trim().split(/\s+/);
    expect(parents).toHaveLength(3);
  });

  test('成功路径：--no-ff 合并 → 状态单独 commit → 工作区干净 → 才调用 gh 评论关票', () => {
    const { dir } = makeRepo();
    const calls = [];
    const summary = mergeTicket(
      {
        repo: dir,
        branch: 'ticket/99-demo',
        base: 'feat/lingcraft-oa-v1',
        checks: ['git status --porcelain'],
        statusNote: '#99 合并提交 <mergeSha>',
        statusAnchor: '| # | 状态 |',
        ticket: 99,
        close: true,
        ghRepo: 'xiegaojun/LingCraft-OA',
      },
      {
        execGh: (cmd, args) => {
          // 调用 gh 时工作区必须已干净且状态文档已提交
          expect(run('git', ['status', '--porcelain'], dir).trim()).toBe('');
          calls.push(args);
        },
      },
    );
    const headSha = run('git', ['rev-parse', 'HEAD'], dir).trim();
    expect(summary.mergeSha).toMatch(/^[0-9a-f]{40}$/);
    expect(summary.statusCommitSha).toBe(headSha);
    expect(headSha).not.toBe(summary.mergeSha);

    const statusText = fs.readFileSync(path.join(dir, 'docs', 'agents', 'implementation-status.md'), 'utf8');
    expect(statusText).toContain(`- #99 合并提交 ${summary.mergeSha}`);

    expect(calls).toHaveLength(2);
    expect(calls[0].slice(0, 3)).toEqual(['issue', 'comment', '99']);
    expect(calls[0].join(' ')).toContain(summary.mergeSha);
    expect(calls[1]).toEqual(['issue', 'close', '99', '--repo', 'xiegaojun/LingCraft-OA']);
  });

  test('--use-current-merge 仅接受分支 tip 与 HEAD 第二父一致的真实合并提交', () => {
    const { dir } = makeRepo();
    run('git', ['merge', '--no-ff', 'ticket/99-demo', '-m', 'manual merge'], dir);
    const head = run('git', ['rev-parse', 'HEAD'], dir).trim();
    const summary = mergeTicket({
      repo: dir,
      branch: 'ticket/99-demo',
      useCurrentMerge: true,
      statusNote: 'ok <shortSha>',
    });
    expect(summary.mergeSha).toBe(head);
    expect(run('git', ['status', '--porcelain'], dir).trim()).toBe('');

    const other = makeRepo();
    run('git', ['checkout', '-b', 'ticket/other'], other.dir);
    fs.writeFileSync(path.join(other.dir, 'other.txt'), 'other\n', 'utf8');
    run('git', ['add', '.'], other.dir);
    run('git', ['commit', '-m', 'other'], other.dir);
    run('git', ['checkout', 'feat/lingcraft-oa-v1'], other.dir);
    run('git', ['merge', '--no-ff', 'ticket/other', '-m', 'other merge'], other.dir);
    expect(() =>
      mergeTicket({ repo: other.dir, branch: 'ticket/99-demo', useCurrentMerge: true, statusNote: 'bad' }),
    ).toThrow(/不是分支 .* 的双父合并提交/);
  });

  test('未显式 --close 时绝不调用 gh；源码不含 push 命令', () => {
    const { dir, ghLog, stubEnv } = makeRepo();
    const res = runCli(dir, ['--branch', 'ticket/99-demo', '--ticket', '99'], stubEnv);
    expect(res.status, res.stderr).toBe(0);
    expect(fs.existsSync(ghLog)).toBe(false);
    expect(fs.readFileSync(scriptPath, 'utf8')).not.toMatch(/git['"\s,\]]+push|['"]push['"]/);
  });

  test('锚点行「待实施」自动改为「已合并 <shortSha>」并插入合并注记', () => {
    const { dir } = makeRepo();
    const statusPath = path.join(dir, 'docs', 'agents', 'implementation-status.md');
    fs.writeFileSync(statusPath, '# Status\n\n| 票 | 内容 | 状态 |\n|---|---|---|\n| #99 | 示例 | 待实施 |\n', 'utf8');
    run('git', ['add', '.'], dir);
    run('git', ['commit', '-m', 'add status row'], dir);
    const summary = mergeTicket({
      repo: dir,
      branch: 'ticket/99-demo',
      base: 'feat/lingcraft-oa-v1',
      statusNote: '- #99 合并提交 <mergeSha>',
      statusAnchor: '| #99 |',
    });
    const text = fs.readFileSync(statusPath, 'utf8');
    expect(text).toContain(`| #99 | 示例 | 已合并 \`${summary.mergeSha.slice(0, 7)}\` |`);
    expect(text).toContain(`- #99 合并提交 ${summary.mergeSha}`);
    expect(text).not.toContain('待实施');
  });

  test('gh 首次调用失败后自动重试并继续关票', () => {
    const { dir } = makeRepo();
    const calls = [];
    let failedOnce = false;
    const summary = mergeTicket(
      {
        repo: dir,
        branch: 'ticket/99-demo',
        base: 'feat/lingcraft-oa-v1',
        statusNote: 'ok',
        ticket: 99,
        close: true,
        ghRepo: 'xiegaojun/LingCraft-OA',
      },
      {
        ghRetryDelayMs: 1,
        execGh: (_cmd, args) => {
          calls.push(args);
          if (!failedOnce && args[1] === 'comment') {
            failedOnce = true;
            throw new Error('Post "https://api.github.com/graphql": EOF');
          }
        },
      },
    );
    expect(summary.ok).toBe(true);
    expect(calls.map((args) => args[1])).toEqual(['comment', 'comment', 'close']);
  });
});
