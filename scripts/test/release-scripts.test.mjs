import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  assertServerBuildFresh,
  buildRelease,
  computeServerSourceDigest,
  prepareReleaseBuild,
} from '../../server/scripts/release-packager.mjs';
import { checkDeployFiles } from '../../scripts/check-deploy-files.mjs';
import { parseCertificatePem } from '../../deploy/server/ssl-cert-meta.mjs';
import { computeReleaseDiskStats, dedupeReleaseFiles } from '../../deploy/server/dedupe-release.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const serverDir = path.join(repoRoot, 'deploy', 'server');
const releaseApplyScript = path.join(serverDir, 'release-apply.sh');
const sslApplyScript = path.join(serverDir, 'ssl-apply.sh');
const certMetaScript = path.join(serverDir, 'ssl-cert-meta.mjs');
const dbRestoreScript = path.join(serverDir, 'db-restore.sh');
const localSwitchScript = path.join(serverDir, 'local-switch.sh');
const versionDeleteScript = path.join(serverDir, 'version-delete.sh');
const promoteInstallScript = path.join(serverDir, 'promote-install.sh');
const sslRunScript = path.join(serverDir, 'ssl-run.sh');
const dbRestoreRunScript = path.join(serverDir, 'db-restore-run.sh');
const dedupeScript = path.join(serverDir, 'dedupe-release.mjs');
const startProdScript = path.join(repoRoot, 'server', 'scripts', 'start-prod.mjs');
const packagerScript = path.join(repoRoot, 'server', 'scripts', 'release-packager.mjs');

test('ESLint 生产边界：server/app 静态 import scripts/tar 报错，import type 放行', async () => {
  const { ESLint } = await import('eslint');
  const eslint = new ESLint({ cwd: repoRoot });
  const bad = await eslint.lintText(
    "import { buildRelease } from '../../scripts/release-packager.mjs';\nimport tar from 'tar';\nexport { buildRelease, tar };\n",
    { filePath: path.join(repoRoot, 'server', 'app', '__boundary_probe__.ts') },
  );
  const restricted = bad[0].messages.filter((m) => m.ruleId === '@typescript-eslint/no-restricted-imports');
  expect(restricted).toHaveLength(2);

  const typeOnly = await eslint.lintText(
    "import type { BuildReleaseResult } from '../../../../scripts/release-packager.mjs';\nexport type T = BuildReleaseResult;\n",
    { filePath: path.join(repoRoot, 'server', 'app', '__boundary_probe__.ts') },
  );
  expect(typeOnly[0].messages.filter((m) => m.ruleId === '@typescript-eslint/no-restricted-imports')).toEqual([]);
});

test('checkDeployFiles：当前仓库通过，CR/通配符/NoNewPrivileges 违规均变红', () => {
  expect(checkDeployFiles(repoRoot)).toEqual([]);

  const fixture = makeTempDir('lc-deploy-check-');
  const writeFixture = (rel, content) => {
    const full = path.join(fixture, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };
  writeFixture('.gitattributes', 'deploy/** text eol=lf\n');
  writeFixture(
    'deploy/server/sudoers-lingcraft',
    'lingcraft-app ALL=(root) NOPASSWD: /opt/lingcraft/ops/local-switch.sh --env test\nlingcraft-deploy ALL=(root) NOPASSWD: /opt/lingcraft/ops/local-switch.sh --env test\n',
  );
  writeFixture('deploy/systemd/lingcraft-env.service.template', 'NoNewPrivileges=false\n');
  writeFixture('deploy/server/ops-common.sh', 'echo ok\n');
  expect(checkDeployFiles(fixture)).toEqual([]);

  writeFixture('deploy/server/ops-common.sh', 'echo ok\r\n');
  writeFixture('deploy/server/sudoers-lingcraft', 'lingcraft-app ALL=(root) NOPASSWD: *\n');
  writeFixture('deploy/systemd/lingcraft-env.service.template', 'NoNewPrivileges=true\n');
  const problems = checkDeployFiles(fixture).join('\n');
  expect(problems).toContain('含 CR 字节');
  expect(problems).toContain('含通配符 *');
  expect(problems).toContain('NoNewPrivileges=false');
});

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** 传给 Git Bash / Windows Node 双方都能识别的正斜杠绝对路径 */
function slash(p) {
  return p.replace(/\\/g, '/');
}

function runScript(scriptPath, args, extraEnv = {}, input) {
  return spawnSync('bash', [slash(scriptPath), ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    input: input === undefined ? undefined : input,
    env: { ...process.env, ...extraEnv },
  });
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function createFakeRelease(releasesDir, releaseId, htmlTag, assetName) {
  const dir = path.join(releasesDir, releaseId);
  fs.mkdirSync(path.join(dir, 'web', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'web', 'index.html'), `<!doctype html><html><title>${htmlTag}</title></html>\n`);
  fs.writeFileSync(
    path.join(dir, 'web', 'version.json'),
    JSON.stringify({ releaseId, version: '0.1.0', buildTime: new Date().toISOString() }),
  );
  fs.writeFileSync(path.join(dir, 'web', 'assets', assetName), `console.log("${htmlTag}");\n`);
  fs.writeFileSync(
    path.join(dir, 'release-meta.json'),
    JSON.stringify({
      releaseId,
      version: '0.1.0',
      gitSha: 'abc1234',
      dirty: false,
      buildTime: new Date().toISOString(),
      remark: htmlTag,
      sha256: '0'.repeat(64),
      sizeBytes: 100,
    }),
  );
  return dir;
}

function removeTreeSync(target) {
  let st;
  try {
    st = fs.lstatSync(target);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (st.isDirectory() && !st.isSymbolicLink()) {
    for (const entry of fs.readdirSync(target)) removeTreeSync(path.join(target, entry));
    fs.rmdirSync(target);
  } else {
    try {
      fs.unlinkSync(target);
    } catch (err) {
      const code = err.code;
      if (code === 'EPERM' || code === 'EISDIR') fs.rmdirSync(target);
      else throw err;
    }
  }
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    removeTreeSync(dir);
  }
});

describe('部署辅助脚本与打包模块（脚本黑盒测试）', () => {
  test('bash -n 语法检查、零通配符 sudoers 与打包模块导出', () => {
    const scripts = [
      releaseApplyScript,
      sslApplyScript,
      dbRestoreScript,
      localSwitchScript,
      versionDeleteScript,
      promoteInstallScript,
      sslRunScript,
      dbRestoreRunScript,
      path.join(serverDir, 'bootstrap-host.sh'),
      path.join(serverDir, 'ensure-env-databases.sh'),
      path.join(serverDir, 'ops-common.sh'),
    ];
    for (const script of scripts) {
      const res = spawnSync('bash', ['-n', slash(script)], { encoding: 'utf8' });
      expect(res.status, `${path.basename(script)}: ${res.stderr}`).toBe(0);
    }
    const sudoers = fs.readFileSync(path.join(serverDir, 'sudoers-lingcraft'), 'utf8');
    const nonComment = sudoers
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(nonComment).not.toContain('*');
    expect(nonComment).toContain('lingcraft-app ALL=(root) NOPASSWD:');
    expect(nonComment).toContain('lingcraft-deploy ALL=(root) NOPASSWD:');
    for (const helper of ['local-switch.sh', 'version-delete.sh', 'ssl-run.sh', 'db-restore-run.sh']) {
      expect(nonComment).toContain(`/opt/lingcraft/ops/${helper} --env test`);
      expect(nonComment).toContain(`/opt/lingcraft/ops/${helper} --env prod`);
    }
    expect(nonComment).toContain('/opt/lingcraft/ops/promote-install.sh --env prod');
    expect(nonComment).not.toContain('/opt/lingcraft/ops/promote-install.sh --env test');
    expect(nonComment).not.toContain('systemd-run');
    expect(nonComment).not.toContain('systemctl');

    // 打包器顶层不得静态 import 根 devDependency 'tar'（惰性动态加载）
    expect(fs.readFileSync(packagerScript, 'utf8')).not.toContain("from 'tar'");
    expect(typeof buildRelease).toBe('function');
  });

  test('release-apply.sh：测试模式原子切换、回退保留旧 assets、失败自动回退与防注入', () => {
    const baseDir = makeTempDir('lc-rel-base-');
    const stateRoot = makeTempDir('lc-rel-state-');
    const releasesDir = path.join(baseDir, 'test', 'releases');
    const relV1 = createFakeRelease(releasesDir, 'rel-aaaa1111', 'version-one', 'app-1111aaaa.js');
    const relV2 = createFakeRelease(releasesDir, 'rel-bbbb2222', 'version-two', 'app-2222bbbb.js');

    // 预置 21 份旧备份文件，验证脚本只保留最新 20 份
    const backupsDir = path.join(baseDir, 'test', 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    for (let i = 0; i < 21; i += 1) {
      const p = path.join(backupsDir, `db-test-2026010100${String(i).padStart(2, '0')}-seed.sql.gz`);
      fs.writeFileSync(p, `old-${i}`);
      const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, i));
      fs.utimesSync(p, ts, ts);
    }

    const env = {
      RELEASE_TEST_MODE: 'true',
      RELEASE_BASE_DIR: slash(baseDir),
      RELEASE_STATE_ROOT: slash(stateRoot),
      RELEASE_HEALTH_TIMEOUT_SECONDS: '3',
    };
    const stateDir = path.join(stateRoot, 'test');
    const currentLink = path.join(baseDir, 'test', 'current');

    // 先切到 v1 作为初始运行版本（此时保留 20 份备份的裁剪逻辑触发）
    const r0 = runScript(
      releaseApplyScript,
      ['--env', 'test', '--release-id', 'rel-aaaa1111', '--task-id', 'task-v1-0000', '--action', 'switch'],
      env,
    );
    expect(r0.status, r0.stderr).toBe(0);
    expect(fs.realpathSync(currentLink)).toBe(fs.realpathSync(relV1));

    // 再切到 v2（operator 带 shell 元字符验证不经 eval 注入）
    const r1 = runScript(
      releaseApplyScript,
      [
        '--env',
        'test',
        '--release-id',
        'rel-bbbb2222',
        '--task-id',
        'task-v2-0001',
        '--action',
        'switch',
        '--operator',
        'admin; touch PWNED',
      ],
      env,
    );
    expect(r1.status, r1.stderr).toBe(0);
    expect(fs.realpathSync(currentLink)).toBe(fs.realpathSync(relV2));
    expect(fs.readFileSync(path.join(baseDir, 'test', 'web-static', 'index.html'), 'utf8')).toContain('version-two');
    const assetsAfterV2 = fs.readdirSync(path.join(baseDir, 'test', 'web-static', 'assets'));
    expect(assetsAfterV2).toEqual(expect.arrayContaining(['app-1111aaaa.js', 'app-2222bbbb.js']));

    const task1 = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks', 'task-v2-0001.json'), 'utf8'));
    expect(task1.status).toBe('success');
    expect(task1.progress).toBe(100);
    expect(task1.fromReleaseId).toBe('rel-aaaa1111');
    expect(task1.targetReleaseId).toBe('rel-bbbb2222');

    const eventsAfterR1 = fs
      .readFileSync(path.join(stateDir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(eventsAfterR1).toHaveLength(2);
    expect(eventsAfterR1[1]).toMatchObject({
      action: 'switch',
      releaseId: 'rel-bbbb2222',
      previousReleaseId: 'rel-aaaa1111',
      operator: 'admin; touch PWNED',
      status: 'success',
    });
    expect(fs.existsSync(path.join(repoRoot, 'PWNED'))).toBe(false);

    const bakFiles = fs.readdirSync(backupsDir).filter((f) => f.endsWith('.sql.gz'));
    expect(bakFiles.length).toBe(20); // 每次备份后统一裁剪为最新 20 份
    expect(fs.readdirSync(backupsDir).filter((f) => f.includes('seed.sql.gz')).length).toBe(18);

    // 切回 v1（回退），v2 的哈希 assets 仍保留在共享 web-static 防旧页面 404
    const r2 = runScript(
      releaseApplyScript,
      ['--env', 'test', '--release-id', 'rel-aaaa1111', '--task-id', 'task-v1-0002', '--action', 'switch'],
      env,
    );
    expect(r2.status, r2.stderr).toBe(0);
    expect(fs.realpathSync(currentLink)).toBe(fs.realpathSync(relV1));
    expect(fs.readFileSync(path.join(baseDir, 'test', 'web-static', 'index.html'), 'utf8')).toContain('version-one');
    expect(fs.existsSync(path.join(baseDir, 'test', 'web-static', 'assets', 'app-2222bbbb.js'))).toBe(true);
    const events2 = fs.readFileSync(path.join(stateDir, 'events.jsonl'), 'utf8').trim().split('\n');
    expect(events2).toHaveLength(3);

    // 模拟新版本健康检查失败：自动切回当前运行的 v1，记录 failed 任务与事件
    const r3 = runScript(
      releaseApplyScript,
      ['--env', 'test', '--release-id', 'rel-bbbb2222', '--task-id', 'task-fail-0003'],
      { ...env, RELEASE_TEST_FORCE_HEALTH_FAIL: 'true' },
    );
    expect(r3.status).not.toBe(0);
    expect(fs.realpathSync(currentLink)).toBe(fs.realpathSync(relV1));
    const failedTask = JSON.parse(fs.readFileSync(path.join(stateDir, 'tasks', 'task-fail-0003.json'), 'utf8'));
    expect(failedTask.status).toBe('failed');
    expect(failedTask.error).toBeTruthy();
    expect(failedTask.fromReleaseId).toBe('rel-aaaa1111');
    const allEvents = fs
      .readFileSync(path.join(stateDir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(allEvents).toHaveLength(4);
    expect(allEvents[3].status).toBe('failed');
    expect(allEvents[3].previousReleaseId).toBe('rel-aaaa1111');
    // 失败事件 releaseId 记录尝试失败的目标版本，实际回退版本写 rolledBackToReleaseId
    expect(allEvents[3].releaseId).toBe('rel-bbbb2222');
    expect(allEvents[3].rolledBackToReleaseId).toBe('rel-aaaa1111');

    // 路径穿越 releaseId 直接拒绝
    const r4 = runScript(
      releaseApplyScript,
      ['--env', 'test', '--release-id', '../escape99', '--task-id', 'task-evil-0001'],
      env,
    );
    expect(r4.status).not.toBe(0);
    expect(fs.realpathSync(currentLink)).toBe(fs.realpathSync(relV1));
  }, 120_000);

  test('ssl-apply.sh（manual/certbot）与 ssl-cert-meta.mjs 证书元数据校验', () => {
    const work = makeTempDir('lc-ssl-test-');
    const sslBase = path.join(work, 'ssl');
    const nginxConfDir = path.join(work, 'nginx');
    fs.mkdirSync(nginxConfDir, { recursive: true });
    const domain = 'release-test.example.com';
    const certPem = path.join(work, 'origin-cert.pem');
    const keyPem = path.join(work, 'origin-key.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPem,
        '-out',
        certPem,
        '-days',
        '30',
        '-subj',
        `/CN=${domain}`,
        '-addext',
        `subjectAltName=DNS:${domain}`,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    const otherKey = path.join(work, 'other-key.pem');
    execFileSync('openssl', ['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', otherKey], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    const env = {
      RELEASE_TEST_MODE: 'true',
      RELEASE_BASE_DIR: slash(path.join(work, 'base')),
      RELEASE_STATE_ROOT: slash(path.join(work, 'state-root')),
      SSL_BASE_DIR: slash(sslBase),
      NGINX_CONF_DIR: slash(nginxConfDir),
    };

    // 有效 manual 证书应用：写证书/配置、删除临时输入副本、返回非敏感元数据 JSON
    const tmpCert = path.join(work, 'upload-cert-1.pem');
    const tmpKey = path.join(work, 'upload-key-1.pem');
    fs.copyFileSync(certPem, tmpCert);
    fs.copyFileSync(keyPem, tmpKey);
    const okRes = runScript(
      sslApplyScript,
      [
        '--env',
        'prod',
        '--domain',
        domain,
        '--mode',
        'manual',
        '--cert-file',
        tmpCert,
        '--key-file',
        tmpKey,
        '--port',
        '7125',
      ],
      env,
    );
    expect(okRes.status, okRes.stderr).toBe(0);
    expect(okRes.stdout).not.toContain('PRIVATE KEY');
    const resultJson = JSON.parse(okRes.stdout.trim().split('\n').pop());
    expect(resultJson.ok).toBe(true);
    expect(resultJson.meta.daysLeft).toBeGreaterThanOrEqual(28);
    expect(resultJson.meta.daysLeft).toBeLessThanOrEqual(30);
    expect(resultJson.meta.fingerprint256).toBeTruthy();
    expect(fs.existsSync(tmpCert)).toBe(false);
    expect(fs.existsSync(tmpKey)).toBe(false);
    const appliedConf = fs.readFileSync(path.join(nginxConfDir, 'lingcraft-prod.conf'), 'utf8');
    expect(appliedConf).toContain(`server_name ${domain};`);
    expect(appliedConf).toContain('proxy_pass http://127.0.0.1:7125;');
    expect(appliedConf).not.toMatch(/__[A-Z0-9_]+__/);
    const appliedCertContent = fs.readFileSync(path.join(sslBase, 'prod', 'fullchain.pem'), 'utf8');
    expect(appliedCertContent).toBe(fs.readFileSync(certPem, 'utf8'));

    // 域名不覆盖：拒绝且不覆盖已部署证书
    const wrongHostCert = path.join(work, 'upload-cert-wrong.pem');
    const wrongHostKey = path.join(work, 'upload-key-wrong.pem');
    fs.copyFileSync(certPem, wrongHostCert);
    fs.copyFileSync(keyPem, wrongHostKey);
    const badHost = runScript(
      sslApplyScript,
      [
        '--env',
        'prod',
        '--domain',
        'evil.example.com',
        '--mode',
        'manual',
        '--cert-file',
        wrongHostCert,
        '--key-file',
        wrongHostKey,
      ],
      env,
    );
    expect(badHost.status).not.toBe(0);
    expect(badHost.stderr).toContain('SAN/CN');

    // 公私钥不匹配：拒绝且原证书不变
    const misCert = path.join(work, 'upload-cert-mis.pem');
    const misKey = path.join(work, 'upload-key-mis.pem');
    fs.copyFileSync(certPem, misCert);
    fs.copyFileSync(otherKey, misKey);
    const misMatch = runScript(
      sslApplyScript,
      ['--env', 'prod', '--domain', domain, '--mode', 'manual', '--cert-file', misCert, '--key-file', misKey],
      env,
    );
    expect(misMatch.status).not.toBe(0);
    expect(misMatch.stderr).toContain('不匹配');
    expect(fs.readFileSync(path.join(sslBase, 'prod', 'fullchain.pem'), 'utf8')).toBe(appliedCertContent);

    // Nginx 注入型域名拒绝
    const inject = runScript(
      sslApplyScript,
      ['--env', 'prod', '--domain', 'a.com; } server {', '--mode', 'certbot'],
      env,
    );
    expect(inject.status).not.toBe(0);

    // certbot 测试模式：不调用真实 certbot，按 letsencrypt 路径渲染配置
    const leLive = path.join(work, 'le-live');
    const certRes = runScript(
      sslApplyScript,
      ['--env', 'test', '--domain', domain, '--mode', 'certbot', '--email', 'ops@example.com'],
      { ...env, LETSENCRYPT_LIVE_DIR: slash(leLive) },
    );
    expect(certRes.status, certRes.stderr).toBe(0);
    const leConf = fs.readFileSync(path.join(nginxConfDir, 'lingcraft-test.conf'), 'utf8');
    expect(leConf).toContain('listen 443 ssl http2;');
    expect(leConf).toContain(slash(path.join(leLive, domain, 'fullchain.pem')));

    // ssl-cert-meta.mjs CLI 与直接函数调用
    const cliOut = execFileSync(process.execPath, [certMetaScript, certPem], { encoding: 'utf8' });
    const cliMeta = JSON.parse(cliOut);
    expect(cliMeta.issuer).toContain(domain);
    expect(cliMeta.expireAt).toBeTruthy();
    expect(cliMeta.daysLeft).toBeGreaterThanOrEqual(28);
    const directMeta = parseCertificatePem(fs.readFileSync(certPem));
    expect(directMeta.fingerprint256).toBe(cliMeta.fingerprint256);

    // ssl-apply 成功后已把非敏感事实元数据落到 <stateRoot>/<env>/ssl-meta.json
    const prodSslMeta = JSON.parse(fs.readFileSync(path.join(work, 'state-root', 'prod', 'ssl-meta.json'), 'utf8'));
    expect(prodSslMeta.domain).toBe(domain);
    expect(prodSslMeta.mode).toBe('manual');
    expect(prodSslMeta.fingerprint).toBeTruthy();

    // ssl-run.sh root wrapper：stdin 直接传 PEM，不写命令行，成功返回 sslMeta 对象
    const okWrap = runScript(
      sslRunScript,
      ['--env', 'prod'],
      env,
      JSON.stringify({
        mode: 'manual',
        domain,
        certPem: fs.readFileSync(certPem, 'utf8'),
        keyPem: fs.readFileSync(keyPem, 'utf8'),
      }),
    );
    expect(okWrap.status, okWrap.stderr).toBe(0);
    const wrapBody = JSON.parse(okWrap.stdout.trim().split('\n').pop());
    expect(wrapBody.ok).toBe(true);
    expect(wrapBody.sslMeta.domain).toBe(domain);
    expect(okWrap.stdout).not.toContain('PRIVATE KEY');

    const badWrap = runScript(
      sslRunScript,
      ['--env', 'prod'],
      env,
      JSON.stringify({
        mode: 'manual',
        domain: 'wrong.example.com',
        certPem: fs.readFileSync(certPem, 'utf8'),
        keyPem: fs.readFileSync(keyPem, 'utf8'),
      }),
    );
    expect(badWrap.status).not.toBe(0);
    expect(JSON.parse(badWrap.stdout.trim().split('\n').pop()).ok).toBe(false);

    // wrapper 额外拒绝命令行多余参数
    const extraArg = runScript(sslRunScript, ['--env', 'prod', '--domain', domain], env, '{}');
    expect(extraArg.status).not.toBe(0);
  }, 120_000);

  test('version-delete.sh：整批原子预检、当前版本/软链/台账只读拒绝、成功写 delete 事件', () => {
    const baseDir = makeTempDir('lc-vdel-base-');
    const stateRoot = makeTempDir('lc-vdel-state-');
    const releasesDir = path.join(baseDir, 'test', 'releases');
    const curId = 'rel-cur-0001';
    const delA = 'rel-del-0001';
    const delB = 'rel-del-0002';
    createFakeRelease(releasesDir, curId, 'cur', 'a.js');
    createFakeRelease(releasesDir, delA, 'delA', 'b.js');
    createFakeRelease(releasesDir, delB, 'delB', 'c.js');
    fs.symlinkSync(
      path.join(releasesDir, curId),
      path.join(baseDir, 'test', 'current'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const sentinel = path.join(path.dirname(baseDir), `lc-sentinel-${path.basename(baseDir)}`);
    tempDirs.push(sentinel);
    fs.mkdirSync(sentinel, { recursive: true });
    fs.writeFileSync(path.join(sentinel, 'keep.txt'), 'sentinel');
    fs.symlinkSync(sentinel, path.join(releasesDir, 'rel-link-001'), process.platform === 'win32' ? 'junction' : 'dir');

    const stateDir = path.join(stateRoot, 'test');
    fs.mkdirSync(path.join(stateDir, 'tasks'), { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'events.jsonl'), '');
    const env = {
      RELEASE_TEST_MODE: 'true',
      RELEASE_BASE_DIR: slash(baseDir),
      RELEASE_STATE_ROOT: slash(stateRoot),
    };

    // 软链接版本拒绝且外部哨兵目录不受影响
    const linkRes = runScript(
      versionDeleteScript,
      ['--env', 'test'],
      env,
      JSON.stringify({ releaseIds: ['rel-link-001'] }),
    );
    expect(linkRes.status).not.toBe(0);
    expect(fs.existsSync(path.join(sentinel, 'keep.txt'))).toBe(true);

    // 含当前版本整批拒绝，其它待删目录也不删
    const mixed = runScript(versionDeleteScript, ['--env', 'test'], env, JSON.stringify({ releaseIds: [delA, curId] }));
    expect(mixed.status).not.toBe(0);
    expect(JSON.parse(mixed.stdout.trim()).ok).toBe(false);
    expect(fs.existsSync(path.join(releasesDir, delA))).toBe(true);

    // events.jsonl 只读不可写 -> 在删任何目录前退出
    const evFile = path.join(stateDir, 'events.jsonl');
    fs.chmodSync(evFile, 0o444);
    try {
      const ro = runScript(versionDeleteScript, ['--env', 'test'], env, JSON.stringify({ releaseIds: [delA] }));
      expect(ro.status).not.toBe(0);
      expect(JSON.parse(ro.stdout.trim()).error).toContain('台账不可写');
      expect(fs.existsSync(path.join(releasesDir, delA))).toBe(true);
    } finally {
      fs.chmodSync(evFile, 0o660);
    }

    // 进行中任务引用保护（30 分钟内 running）
    fs.writeFileSync(
      path.join(stateDir, 'tasks', 'task-busy-001.json'),
      JSON.stringify({ status: 'running', targetReleaseId: delB, updatedAt: new Date().toISOString() }),
    );
    const busy = runScript(versionDeleteScript, ['--env', 'test'], env, JSON.stringify({ releaseIds: [delB] }));
    expect(busy.status).not.toBe(0);
    expect(fs.existsSync(path.join(releasesDir, delB))).toBe(true);
    fs.writeFileSync(
      path.join(stateDir, 'tasks', 'task-busy-001.json'),
      JSON.stringify({ status: 'success', targetReleaseId: delB, updatedAt: new Date().toISOString() }),
    );

    // 正常删除 delA：物理目录消失并写 delete 事件
    const ok = runScript(
      versionDeleteScript,
      ['--env', 'test'],
      env,
      JSON.stringify({ releaseIds: [delA], operator: 'tester' }),
    );
    expect(ok.status, ok.stderr).toBe(0);
    expect(JSON.parse(ok.stdout.trim()).deletedCount).toBe(1);
    expect(fs.existsSync(path.join(releasesDir, delA))).toBe(false);
    const events = fs
      .readFileSync(evFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(events.at(-1)).toMatchObject({
      action: 'delete',
      status: 'success',
      releaseIds: [delA],
      operator: 'tester',
    });
  }, 60_000);

  test('promote-install.sh：仅允许 test→prod 原子安装、排除运行期目录、幂等与软链/越界拒绝', () => {
    const baseDir = makeTempDir('lc-promote-base-');
    const stateRoot = makeTempDir('lc-promote-state-');
    const testReleases = path.join(baseDir, 'test', 'releases');
    const prodReleases = path.join(baseDir, 'prod', 'releases');
    fs.mkdirSync(prodReleases, { recursive: true });

    const relId = 'rel-push-0001';
    const src = createFakeRelease(testReleases, relId, 'push-one', 'p.js');
    fs.mkdirSync(path.join(src, 'server', '.egg'), { recursive: true });
    fs.writeFileSync(path.join(src, 'server', '.egg', 'manifest.json'), '{}');
    fs.mkdirSync(path.join(src, 'server', 'logs'), { recursive: true });
    fs.writeFileSync(path.join(src, 'server', 'logs', 'runtime.log'), 'log');
    fs.mkdirSync(path.join(src, 'server', 'run'), { recursive: true });
    fs.writeFileSync(path.join(src, 'server', 'run', 'pid'), '123');
    fs.writeFileSync(path.join(src, 'server', 'app.js'), 'console.log("app");\n');

    createFakeRelease(testReleases, 'rel-badmeta-01', 'bad', 'x.js');
    fs.writeFileSync(
      path.join(testReleases, 'rel-badmeta-01', 'release-meta.json'),
      JSON.stringify({ releaseId: 'rel-other-999' }),
    );

    const sentinel = path.join(path.dirname(baseDir), `lc-promote-sentinel-${path.basename(baseDir)}`);
    tempDirs.push(sentinel);
    fs.mkdirSync(sentinel, { recursive: true });
    fs.writeFileSync(path.join(sentinel, 'keep.txt'), 'sentinel');
    fs.symlinkSync(
      sentinel,
      path.join(testReleases, 'rel-link-0001'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const env = {
      RELEASE_TEST_MODE: 'true',
      RELEASE_BASE_DIR: slash(baseDir),
      RELEASE_STATE_ROOT: slash(stateRoot),
    };
    const install = (targetEnv, body) =>
      runScript(promoteInstallScript, ['--env', targetEnv], env, JSON.stringify(body));

    // 首次安装成功：复制全部运行资产但排除 .egg/logs/run
    const first = install('prod', { sourceEnv: 'test', releaseId: relId, operator: 'tester' });
    expect(first.status, first.stderr + first.stdout).toBe(0);
    const firstBody = JSON.parse(first.stdout.trim());
    expect(firstBody).toMatchObject({ ok: true, alreadyExists: false, releaseId: relId });
    const dest = path.join(prodReleases, relId);
    expect(fs.existsSync(path.join(dest, 'release-meta.json'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'web', 'index.html'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'server', 'app.js'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'server', '.egg'))).toBe(false);
    expect(fs.existsSync(path.join(dest, 'server', 'logs'))).toBe(false);
    expect(fs.existsSync(path.join(dest, 'server', 'run'))).toBe(false);

    // 目标已存在同版本 -> 幂等返回 alreadyExists
    const again = install('prod', { sourceEnv: 'test', releaseId: relId });
    expect(again.status).toBe(0);
    expect(JSON.parse(again.stdout.trim())).toMatchObject({ ok: true, alreadyExists: true });

    // 源软链拒绝且外部哨兵不受影响
    const link = install('prod', { sourceEnv: 'test', releaseId: 'rel-link-0001' });
    expect(link.status).not.toBe(0);
    expect(JSON.parse(link.stdout.trim()).ok).toBe(false);
    expect(fs.existsSync(path.join(sentinel, 'keep.txt'))).toBe(true);
    expect(fs.existsSync(path.join(prodReleases, 'rel-link-0001'))).toBe(false);

    // 元数据 releaseId 不匹配、源不存在、路径穿越、同环境、反向环境均拒绝
    for (const [targetEnv, body] of [
      ['prod', { sourceEnv: 'test', releaseId: 'rel-badmeta-01' }],
      ['prod', { sourceEnv: 'test', releaseId: 'rel-missing-01' }],
      ['prod', { sourceEnv: 'test', releaseId: '../escape-99' }],
      ['prod', { sourceEnv: 'prod', releaseId: relId }],
      ['test', { sourceEnv: 'test', releaseId: relId }],
      ['test', { sourceEnv: 'prod', releaseId: relId }],
    ]) {
      const bad = install(targetEnv, body);
      expect(bad.status, `${targetEnv} ${JSON.stringify(body)}`).not.toBe(0);
      expect(JSON.parse(bad.stdout.trim()).ok).toBe(false);
    }

    // 命令行参数严格为 --env <test|prod>，多余参数 exit 2
    const extraArg = runScript(
      promoteInstallScript,
      ['--env', 'prod', '--source', 'test'],
      env,
      JSON.stringify({ sourceEnv: 'test', releaseId: relId }),
    );
    expect(extraArg.status).toBe(2);
  }, 60_000);

  test('release-apply 失败 trap 与磁盘兜底 + local-switch.sh 测试模式真实调起子进程到终态', () => {
    const baseDir = makeTempDir('lc-lsw-base-');
    const stateRoot = makeTempDir('lc-lsw-state-');
    const releasesDir = path.join(baseDir, 'test', 'releases');
    createFakeRelease(releasesDir, 'rel-base-001', 'base-one', 'b1.js');
    createFakeRelease(releasesDir, 'rel-next-002', 'next-two', 'n2.js');
    const env = {
      RELEASE_TEST_MODE: 'true',
      RELEASE_BASE_DIR: slash(baseDir),
      RELEASE_STATE_ROOT: slash(stateRoot),
      RELEASE_HEALTH_TIMEOUT_SECONDS: '3',
    };
    const stateDir = path.join(stateRoot, 'test');
    const tasksDir = path.join(stateDir, 'tasks');

    // 不存在目标版本：非 0 退出且 task JSON 明确 failed（绝不永久 pending）
    const miss = runScript(
      releaseApplyScript,
      ['--env', 'test', '--release-id', 'rel-miss-999', '--task-id', 'task-miss-0001'],
      env,
    );
    expect(miss.status).not.toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(tasksDir, 'task-miss-0001.json'), 'utf8')).status).toBe('failed');

    // 磁盘阈值拦截分支：超大最小剩余字节阈值 -> failed 且不切换
    const disk = runScript(
      releaseApplyScript,
      ['--env', 'test', '--release-id', 'rel-base-001', '--task-id', 'task-disk-0001'],
      { ...env, RELEASE_MIN_FREE_BYTES: '999999999999999999' },
    );
    expect(disk.status).not.toBe(0);
    const diskTask = JSON.parse(fs.readFileSync(path.join(tasksDir, 'task-disk-0001.json'), 'utf8'));
    expect(diskTask.status).toBe('failed');
    expect(diskTask.error).toContain('磁盘剩余空间不足');

    // local-switch.sh wrapper：命令行仅 --env test，业务参数走 stdin JSON，后台子进程切到终态
    const wrap = runScript(
      localSwitchScript,
      ['--env', 'test'],
      env,
      JSON.stringify({ action: 'switch', releaseId: 'rel-next-002', taskId: 'task-wrap-0001', operator: 'wrap-admin' }),
    );
    expect(wrap.status, wrap.stderr).toBe(0);
    expect(JSON.parse(wrap.stdout.trim()).ok).toBe(true);

    const taskFile = path.join(tasksDir, 'task-wrap-0001.json');
    const deadline = Date.now() + 20_000;
    let task = {};
    while (Date.now() < deadline) {
      if (fs.existsSync(taskFile)) {
        try {
          task = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
        } catch {
          task = {};
        }
        if (task.status === 'success' || task.status === 'failed') break;
      }
      sleepMs(200);
    }
    expect(task.status).toBe('success');
    expect(fs.realpathSync(path.join(baseDir, 'test', 'current'))).toBe(
      fs.realpathSync(path.join(releasesDir, 'rel-next-002')),
    );
  }, 90_000);

  test('db-restore-run.sh 测试模式：stdin JSON 异步执行到 success 且生成模拟安全快照', async () => {
    const baseDir = makeTempDir('lc-dbrest-base-');
    const stateRoot = makeTempDir('lc-dbrest-state-');
    const backupsDir = path.join(baseDir, 'test', 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.writeFileSync(path.join(backupsDir, 'manual-backup.sql.gz'), gzipSync(Buffer.from('SELECT 1;\n')));
    const env = {
      RELEASE_TEST_MODE: 'true',
      RELEASE_BASE_DIR: slash(baseDir),
      RELEASE_STATE_ROOT: slash(stateRoot),
    };
    const taskId = 'task-dbrest-0001';
    const res = runScript(
      dbRestoreRunScript,
      ['--env', 'test'],
      env,
      JSON.stringify({ backupFile: 'manual-backup.sql.gz', taskId, operator: 'restore-op' }),
    );
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout.trim())).toMatchObject({ ok: true, taskId, mode: 'detached-spawn' });

    const stateDir = path.join(stateRoot, 'test');
    const taskFile = path.join(stateDir, 'tasks', `${taskId}.json`);
    let task = {};
    await vi.waitFor(
      () => {
        task = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
        expect(task.status === 'success' || task.status === 'failed').toBe(true);
      },
      { timeout: 20_000, interval: 200 },
    );
    expect(task.status).toBe('success');
    const events = fs
      .readFileSync(path.join(stateDir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(events.at(-1)).toMatchObject({ action: 'db-restore', status: 'success', operator: 'restore-op' });
    expect(fs.existsSync(events.at(-1).backupFile)).toBe(true);

    // 路径穿越与非法库文件名拒绝且不启动子进程
    const bad = runScript(
      dbRestoreRunScript,
      ['--env', 'test'],
      env,
      JSON.stringify({ backupFile: '../escape.sql.gz', taskId: 'task-dbrest-bad1' }),
    );
    expect(bad.status).not.toBe(0);
    expect(JSON.parse(bad.stdout.trim()).status).toBe(400);
  }, 60_000);

  test('dedupe-release.mjs：跨版本同内容硬链接、独占字节统计与删除一侧后另一侧完好', () => {
    const root = makeTempDir('lc-dedupe-');
    const releasesDir = path.join(root, 'releases');
    const v1 = 'rel-dedup-001';
    const v2 = 'rel-dedup-002';
    const shared = Buffer.alloc(64 * 1024, 7);
    for (const [id, uniqueSize] of [
      [v1, 111],
      [v2, 222],
    ]) {
      const dir = path.join(releasesDir, id);
      fs.mkdirSync(path.join(dir, '.egg'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'shared.bin'), shared);
      fs.writeFileSync(path.join(dir, 'unique.bin'), Buffer.alloc(uniqueSize, 3));
      fs.writeFileSync(path.join(dir, '.egg', 'manifest.json'), 'ignored-egg-file');
    }

    const cliOut = execFileSync(
      process.execPath,
      [slash(dedupeScript), '--env', 'test', '--release-id', v2, '--releases-dir', slash(releasesDir)],
      { encoding: 'utf8' },
    );
    expect(JSON.parse(cliOut).ok).toBe(true);

    const f1 = path.join(releasesDir, v1, 'shared.bin');
    const f2 = path.join(releasesDir, v2, 'shared.bin');
    expect(fs.statSync(f1).ino).toBe(fs.statSync(f2).ino);
    expect(fs.statSync(f1).nlink).toBe(2);
    expect(fs.statSync(path.join(releasesDir, v1, 'unique.bin')).ino).not.toBe(
      fs.statSync(path.join(releasesDir, v2, 'unique.bin')).ino,
    );
    // .egg 跳过不参与硬链接去重
    expect(fs.statSync(path.join(releasesDir, v1, '.egg', 'manifest.json')).nlink).toBe(1);

    const stats = computeReleaseDiskStats(releasesDir);
    const item1 = stats.byRelease.find((r) => r.releaseId === v1);
    const item2 = stats.byRelease.find((r) => r.releaseId === v2);
    expect(item1.exclusiveBytes).toBe(111);
    expect(item2.exclusiveBytes).toBe(222);
    expect(item1.sharedBytes).toBe(64 * 1024);
    expect(item2.sharedBytes).toBe(64 * 1024);
    expect(stats.totals.physicalUniqueBytes).toBe(111 + 222 + 64 * 1024);

    removeTreeSync(path.join(releasesDir, v1));
    expect(fs.readFileSync(f2).equals(shared)).toBe(true);

    // 直接函数接口同样可用
    const again = dedupeReleaseFiles(releasesDir, v2);
    expect(again.linkedFiles).toBe(0);
  }, 60_000);

  test('start-prod.mjs --gen-manifest-only 只生成 manifest 后退出不监听端口', async () => {
    const dir = makeTempDir('lc-manifest-');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'lc-mini-manifest', type: 'module' }));
    fs.writeFileSync(path.join(dir, 'app.js'), 'export default class AppBootHook {}\n');
    const res = spawnSync(process.execPath, [startProdScript, '--base-dir', dir, '--gen-manifest-only'], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, HOME: dir, USERPROFILE: dir },
    });
    expect(res.status, `${res.stderr}\n${res.stdout}`).toBe(0);
    expect(res.stdout).not.toContain('[start-prod] listening on');
    expect(fs.existsSync(path.join(dir, '.egg', 'manifest.json'))).toBe(true);

    // --skip-build 复用产物时 releaseId 不一致直接拒绝，绝不覆写制造错配（C17）
    fs.mkdirSync(path.join(dir, 'web', 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'web', 'dist', 'version.json'),
      JSON.stringify({ releaseId: 'rel-embedded-1', buildTime: new Date().toISOString() }),
    );
    await expect(buildRelease({ projectRoot: dir, build: false, releaseId: 'rel-mismatch-99' })).rejects.toThrow(
      /skip-build 产物内嵌 releaseId/,
    );
  }, 90_000);

  test('release-packager build:false releaseId 一致性：不匹配拒绝、匹配或未传用内嵌值且不改写 version.json', async () => {
    const dir = makeTempDir('lc-skip-build-');
    fs.mkdirSync(path.join(dir, 'web', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'lc-skip-mini', version: '0.1.0', type: 'module' }),
    );
    fs.writeFileSync(
      path.join(dir, 'server', 'package.json'),
      JSON.stringify({ name: '@lingcraft/server', version: '0.1.0', type: 'module' }),
    );
    const versionPath = path.join(dir, 'web', 'dist', 'version.json');
    const rawVersion = JSON.stringify({ releaseId: 'rel-embedded-1', buildTime: new Date().toISOString() });
    fs.writeFileSync(versionPath, rawVersion);

    await expect(buildRelease({ projectRoot: dir, build: false, releaseId: 'rel-mismatch-99' })).rejects.toThrow(
      /skip-build 产物内嵌 releaseId/,
    );
    // 相等或未传 releaseId 时通过 releaseId 门禁进入后续产物检查（最小夹具缺 server/dist/app.js 在此报错），且绝不覆写 version.json
    await expect(buildRelease({ projectRoot: dir, build: false, releaseId: 'rel-embedded-1' })).rejects.toThrow(
      /后端编译产物不存在/,
    );
    await expect(buildRelease({ projectRoot: dir, build: false })).rejects.toThrow(/后端编译产物不存在/);
    expect(fs.readFileSync(versionPath, 'utf8')).toBe(rawVersion);
  }, 30_000);

  function makeBuildFixture(releaseId = 'rel-fresh-0001') {
    const dir = makeTempDir('lc-fresh-build-');
    fs.mkdirSync(path.join(dir, 'server', 'app', 'module'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'web', 'dist'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'lc-fresh', version: '0.1.0' }));
    fs.writeFileSync(path.join(dir, 'server', 'app', 'module', 'sample.ts'), 'export const value: string = "v1";\n');
    fs.writeFileSync(path.join(dir, 'server', 'tsconfig.build.json'), '{"compilerOptions":{"outDir":"dist"}}');
    fs.writeFileSync(
      path.join(dir, 'web', 'dist', 'version.json'),
      JSON.stringify({ releaseId, buildTime: new Date().toISOString() }),
    );
    return { dir, releaseId };
  }

  test('prepareReleaseBuild build:true 先清空旧 server/dist、先 typecheck 后 build 并写入源码摘要戳', async () => {
    const { dir, releaseId } = makeBuildFixture();
    const distDir = path.join(dir, 'server', 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'stale-removed-module.js'), 'console.log("stale");\n');

    const calls = [];
    const fakeRun = (cmd, args) => {
      expect(cmd).toBe('pnpm');
      expect(fs.existsSync(path.join(distDir, 'stale-removed-module.js'))).toBe(false);
      calls.push(args[0]);
      if (args[0] === 'build') {
        fs.mkdirSync(path.join(distDir, 'app', 'module'), { recursive: true });
        fs.writeFileSync(path.join(distDir, 'app.js'), 'export default 1;\n');
        fs.writeFileSync(path.join(distDir, 'app', 'module', 'sample.js'), 'export const value = "v1";\n');
      }
    };

    const out = prepareReleaseBuild({ projectRoot: dir, releaseId, build: true, runCommand: fakeRun });
    expect(out.releaseId).toBe(releaseId);
    expect(calls).toEqual(['typecheck', 'build']);
    expect(fs.existsSync(path.join(distDir, 'stale-removed-module.js'))).toBe(false);
    expect(assertServerBuildFresh(dir).releaseId).toBe(releaseId);

    // 构建后修改任一后端 .ts 源码：--skip-build 直接拒绝，恢复后重新放行
    const srcFile = path.join(dir, 'server', 'app', 'module', 'sample.ts');
    fs.writeFileSync(srcFile, 'export const value: string = "v2";\n');
    expect(computeServerSourceDigest(dir)).not.toBe(
      JSON.parse(fs.readFileSync(path.join(distDir, '.build-meta.json'), 'utf8')).sourceDigest,
    );
    expect(() => prepareReleaseBuild({ projectRoot: dir, build: false })).toThrow(/后端产物与当前源码不一致/);
    await expect(buildRelease({ projectRoot: dir, build: false })).rejects.toThrow(/后端产物与当前源码不一致/);

    // 缺构建摘要戳的旧 dist 也拒绝
    fs.writeFileSync(srcFile, 'export const value: string = "v1";\n');
    expect(() => assertServerBuildFresh(dir)).not.toThrow();
    fs.unlinkSync(path.join(distDir, '.build-meta.json'));
    expect(() => assertServerBuildFresh(dir)).toThrow(/缺少 .build-meta.json/);
  });

  test('prepareReleaseBuild 拒绝构建期间源码变动与 tsc 未产出新 app.js 的情况', () => {
    const { dir, releaseId } = makeBuildFixture();
    const mutateDuringBuild = (cmd, args) => {
      if (args[0] === 'build') {
        fs.writeFileSync(
          path.join(dir, 'server', 'app', 'module', 'sample.ts'),
          'export const value: string = "mutated";\n',
        );
        fs.mkdirSync(path.join(dir, 'server', 'dist'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'server', 'dist', 'app.js'), 'export default 1;\n');
      }
    };
    expect(() =>
      prepareReleaseBuild({ projectRoot: dir, releaseId, build: true, runCommand: mutateDuringBuild }),
    ).toThrow(/构建期间后端源码发生变动/);

    const noEmitRun = (cmd, args) => {
      if (args[0] === 'build') {
        fs.writeFileSync(path.join(dir, 'web', 'dist', 'version.json'), JSON.stringify({ releaseId }));
      }
    };
    expect(() => prepareReleaseBuild({ projectRoot: dir, releaseId, build: true, runCommand: noEmitRun })).toThrow(
      /后端编译产物不存在/,
    );
  });

  function makePackagerVersionFixture(rootVersion = '0.1.0') {
    const dir = makeTempDir('lc-packager-version-');
    const releaseId = '20261231-120000-abcdef1';
    fs.mkdirSync(path.join(dir, 'server', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'server', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'server', 'config'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'web', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'patches'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'lc-packager-fixture', version: rootVersion, type: 'module' }),
    );
    fs.writeFileSync(
      path.join(dir, 'server', 'package.json'),
      JSON.stringify({ name: '@lingcraft/server', version: '9.9.9', type: 'module' }),
    );
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - web\n  - server\n');
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
    fs.writeFileSync(path.join(dir, 'server', 'scripts', 'start-prod.mjs'), "console.log('start');\n");
    fs.writeFileSync(path.join(dir, 'server', 'config', 'config.json'), '{}\n');
    for (let i = 0; i < 15; i += 1) {
      const modDir = path.join(dir, 'server', 'app', 'module', `mod${i}`);
      fs.mkdirSync(modDir, { recursive: true });
      fs.writeFileSync(path.join(modDir, 'package.json'), JSON.stringify({ name: `mod${i}` }));
    }
    fs.writeFileSync(path.join(dir, 'server', 'dist', 'app.js'), 'export default 1;\n');
    fs.writeFileSync(
      path.join(dir, 'server', 'dist', '.build-meta.json'),
      JSON.stringify({
        releaseId,
        sourceDigest: computeServerSourceDigest(dir),
        builtAt: new Date().toISOString(),
      }),
    );
    fs.writeFileSync(
      path.join(dir, 'web', 'dist', 'version.json'),
      JSON.stringify({ releaseId, buildTime: new Date().toISOString() }),
    );
    fs.writeFileSync(path.join(dir, 'web', 'dist', 'index.html'), '<!doctype html><html></html>\n');
    return { dir, releaseId };
  }

  function fakePackagerRunCommand() {
    const calls = [];
    const runCommand = (cmd, args, opts = {}) => {
      calls.push({ cmd, args });
      if (args.includes('list')) {
        const dependencies = { leoric: {} };
        for (let i = 0; i < 55; i += 1) dependencies[`prod-pkg-${i}`] = {};
        return JSON.stringify([{ dependencies }]);
      }
      if (args[0] === 'install') {
        const driverDir = path.join(opts.cwd, 'node_modules', 'leoric', 'lib', 'drivers', 'mysql');
        fs.mkdirSync(driverDir, { recursive: true });
        fs.writeFileSync(path.join(driverDir, 'index.js'), '// allowPublicKeyRetrieval\n');
        return '';
      }
      return '';
    };
    return { runCommand, calls };
  }

  test('release-packager 版本号：写入自定义 version 到 release-meta.json 与 web/version.json，非法版本号拒绝', async () => {
    const { dir, releaseId } = makePackagerVersionFixture('0.1.0');
    const { runCommand, calls } = fakePackagerRunCommand();
    const result = await buildRelease({
      projectRoot: dir,
      build: false,
      releaseId,
      version: '1.2.3-beta.1',
      remark: '自定义版本号',
      runCommand,
    });
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(result.releaseDir, 'release-meta.json'), 'utf8'));
      const webVersion = JSON.parse(fs.readFileSync(path.join(result.releaseDir, 'web', 'version.json'), 'utf8'));
      expect(meta).toMatchObject({ releaseId, version: '1.2.3-beta.1', remark: '自定义版本号' });
      expect(webVersion.version).toBe('1.2.3-beta.1');
      expect(webVersion.releaseId).toBe(releaseId);
      expect(result.meta.version).toBe('1.2.3-beta.1');
      expect(calls.some((c) => c.args[0] === 'install')).toBe(true);
    } finally {
      await result.cleanup();
    }

    for (const bad of ['', '1.0', 'v1.2.3', '01.2.3', '1.2.3+build', 'a'.repeat(51)]) {
      await expect(
        buildRelease({ projectRoot: dir, build: false, releaseId, version: bad, runCommand }),
      ).rejects.toThrow(/版本号/);
    }
  }, 60_000);

  test('release-packager 版本号：未传入 version 时仅以根 package.json 的 version 为准（不使用 server/package.json 版本），缺失/为空/非法拒绝', async () => {
    const { dir, releaseId } = makePackagerVersionFixture('0.7.8');
    const { runCommand } = fakePackagerRunCommand();
    const result = await buildRelease({ projectRoot: dir, build: false, releaseId, runCommand });
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(result.releaseDir, 'release-meta.json'), 'utf8'));
      const webVersion = JSON.parse(fs.readFileSync(path.join(result.releaseDir, 'web', 'version.json'), 'utf8'));
      expect(meta.version).toBe('0.7.8');
      expect(webVersion.version).toBe('0.7.8');
      expect(meta.version).not.toBe('9.9.9');
    } finally {
      await result.cleanup();
    }

    // 根 package.json 的 version 为空串：明确拒绝，不回退 server/package.json 或内置默认版本
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'lc-packager-fixture', version: '', type: 'module' }),
    );
    await expect(buildRelease({ projectRoot: dir, build: false, releaseId, runCommand })).rejects.toThrow(
      '未传入版本号，且无法读取项目根 package.json 的 version',
    );
    // 根 package.json 缺失 version 字段：同样明确拒绝
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'lc-packager-fixture', type: 'module' }),
    );
    await expect(buildRelease({ projectRoot: dir, build: false, releaseId, runCommand })).rejects.toThrow(
      '未传入版本号，且无法读取项目根 package.json 的 version',
    );
    // 根 package.json 文件缺失：同样明确拒绝
    fs.rmSync(path.join(dir, 'package.json'));
    await expect(buildRelease({ projectRoot: dir, build: false, releaseId, runCommand })).rejects.toThrow(
      '未传入版本号，且无法读取项目根 package.json 的 version',
    );
    // 根 package.json 的 version 非法：按根 package.json 口径拒绝
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'lc-packager-fixture', version: '1.0', type: 'module' }),
    );
    await expect(buildRelease({ projectRoot: dir, build: false, releaseId, runCommand })).rejects.toThrow(
      /项目根 package\.json 的 version 格式不正确/,
    );
  }, 60_000);
});
