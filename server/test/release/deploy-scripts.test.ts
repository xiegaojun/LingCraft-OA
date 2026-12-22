import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { buildRelease } from '../../scripts/release-packager.mjs';
import { parseCertificatePem } from '../../../deploy/server/ssl-cert-meta.mjs';

const repoRoot = path.resolve(process.cwd(), '..');
const releaseApplyScript = path.join(repoRoot, 'deploy', 'server', 'release-apply.sh');
const sslApplyScript = path.join(repoRoot, 'deploy', 'server', 'ssl-apply.sh');
const certMetaScript = path.join(repoRoot, 'deploy', 'server', 'ssl-cert-meta.mjs');
const dbRestoreScript = path.join(repoRoot, 'deploy', 'server', 'db-restore.sh');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** 传给 Git Bash / Windows Node 双方都能识别的正斜杠绝对路径 */
function slash(p: string): string {
  return p.replace(/\\/g, '/');
}

function runScript(scriptPath: string, args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync('bash', [slash(scriptPath), ...args], {
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ...extraEnv },
  });
}

function createFakeRelease(releasesDir: string, releaseId: string, htmlTag: string, assetName: string) {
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

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

describe('部署辅助脚本与打包模块（Seam A 轻量测试）', () => {
  test('bash -n 语法检查与打包模块导出', () => {
    for (const script of [releaseApplyScript, sslApplyScript, dbRestoreScript]) {
      const res = spawnSync('bash', ['-n', slash(script)], { encoding: 'utf8' });
      expect(res.status, res.stderr).toBe(0);
    }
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

    const env: Record<string, string> = {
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
    expect(fs.existsSync(path.join(process.cwd(), 'PWNED'))).toBe(false);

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

    const env: Record<string, string> = {
      RELEASE_TEST_MODE: 'true',
      RELEASE_BASE_DIR: slash(path.join(work, 'base')),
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
    const resultJson = JSON.parse(okRes.stdout.trim().split('\n').pop()!);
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
  }, 120_000);
});
