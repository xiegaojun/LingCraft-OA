import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';

const SCRIPT_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'check-css-tokens.mjs');
const tempDirs = [];

function makeFixture(baseline = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-css-ratchet-'));
  tempDirs.push(root);
  const webSrcDir = path.join(root, 'web', 'src');
  fs.mkdirSync(path.join(webSrcDir, 'styles'), { recursive: true });
  fs.mkdirSync(path.join(webSrcDir, 'views'), { recursive: true });
  const baselinePath = path.join(root, 'baseline.json');
  const rawBaseline = `${JSON.stringify(baseline, null, 2)}\n`;
  fs.writeFileSync(baselinePath, rawBaseline, 'utf8');
  return { root, webSrcDir, baselinePath, rawBaseline };
}

function runCheck(fixture, extraArgs = []) {
  return spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--root', fixture.webSrcDir, '--baseline', fixture.baselinePath, '--skip-theme-check', ...extraArgs],
    { encoding: 'utf8' },
  );
}

afterEach(async () => {
  while (tempDirs.length) {
    // 使用异步 fs.promises.rm（当前 Windows Node 环境下同步 rmSync 删除目录不可靠）
    await fs.promises.rm(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('CSS 裸色棘轮防绕过与基线只降不升（黑盒 CLI）', () => {
  test('普通业务 .vue 无裸色值通过检查', () => {
    const fixture = makeFixture();
    fs.writeFileSync(
      path.join(fixture.webSrcDir, 'views', 'Clean.vue'),
      '<template><div class="card">ok</div></template>\n<style scoped>.card { color: var(--lc-text-primary); }</style>\n',
    );
    const res = runCheck(fixture);
    expect(res.status, res.stderr).toBe(0);
  });

  test('业务文件新增 hex 失败；自定义属性 --foo: rgba(...) 同样计入裸色失败', () => {
    const fixture = makeFixture();
    const target = path.join(fixture.webSrcDir, 'views', 'Dirty.vue');
    fs.writeFileSync(target, '<style>.a { color: #ff5722; }</style>\n');
    const hexRes = runCheck(fixture);
    expect(hexRes.status).not.toBe(0);
    expect(hexRes.stderr).toContain('web/src/views/Dirty.vue');

    fs.writeFileSync(target, '<style>.a { --foo: rgba(255, 0, 0, 0.8); }</style>\n');
    const rgbaPropRes = runCheck(fixture);
    expect(rgbaPropRes.status).not.toBe(0);
    expect(rgbaPropRes.stderr).toContain('web/src/views/Dirty.vue');
  });

  test('console.css 不再整文件豁免（超自身基线即失败），desktop.css 仍是唯一豁免令牌文件', () => {
    const fixture = makeFixture({ 'web/src/styles/console.css': 1 });
    const consoleCss = path.join(fixture.webSrcDir, 'styles', 'console.css');
    fs.writeFileSync(consoleCss, ':root { --lc-a: #111111; }\n.rule { border-color: var(--lc-a); }\n');
    fs.writeFileSync(
      path.join(fixture.webSrcDir, 'styles', 'desktop.css'),
      'html.dark { --lc-b: #222222; --lc-c: rgba(0, 0, 0, 0.5); }\n',
    );
    // console.css 基线计 1 处裸色，现有 1 处通过；desktop.css 的 hex/rgba 豁免不计
    expect(runCheck(fixture).status).toBe(0);

    fs.appendFileSync(consoleCss, '.extra { background: rgba(10, 20, 30, 0.6); }\n');
    const over = runCheck(fixture);
    expect(over.status).not.toBe(0);
    expect(over.stderr).toContain('web/src/styles/console.css');
  });

  test('--update-baseline 拒绝调高计数且不改写原文件；降低计数后成功收紧并移除 0 裸色条目', () => {
    const baseline = { 'web/src/views/Panel.vue': 2, 'web/src/views/Other.vue': 1 };
    const fixture = makeFixture(baseline);
    const panelPath = path.join(fixture.webSrcDir, 'views', 'Panel.vue');
    const otherPath = path.join(fixture.webSrcDir, 'views', 'Other.vue');
    fs.writeFileSync(panelPath, '<style>.p { color: #111111; border-color: #222222; background: #333333; }</style>\n');
    fs.writeFileSync(otherPath, '<style>.o { color: #444444; }</style>\n');

    const before = fs.readFileSync(fixture.baselinePath, 'utf8');
    const rejected = runCheck(fixture, ['--update-baseline']);
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain('只降不升');
    expect(fs.readFileSync(fixture.baselinePath, 'utf8')).toBe(before);

    // 新文件出现裸色也拒绝收紧写入
    fs.writeFileSync(path.join(fixture.webSrcDir, 'views', 'NewDirty.vue'), '<style>.n { color: #555555; }</style>\n');
    const newDirty = runCheck(fixture, ['--update-baseline']);
    expect(newDirty.status).not.toBe(0);
    expect(fs.readFileSync(fixture.baselinePath, 'utf8')).toBe(before);

    // 清理 NewDirty 并收紧 Panel 到 1、Other 到 0
    fs.writeFileSync(
      path.join(fixture.webSrcDir, 'views', 'NewDirty.vue'),
      '<style>.n { color: var(--lc-text-primary); }</style>\n',
    );
    fs.writeFileSync(panelPath, '<style>.p { color: #111111; }</style>\n');
    fs.writeFileSync(otherPath, '<style>.o { color: var(--lc-text-primary); }</style>\n');
    const updated = runCheck(fixture, ['--update-baseline']);
    expect(updated.status, updated.stderr).toBe(0);
    expect(JSON.parse(fs.readFileSync(fixture.baselinePath, 'utf8'))).toEqual({
      'web/src/views/Panel.vue': 1,
    });
  });
});
