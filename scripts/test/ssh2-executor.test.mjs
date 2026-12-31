import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import {
  closeAllSshConnections,
  openSshStream,
  runSsh,
  runSshNode,
  runSshRaw,
  shq,
  uploadSshFile,
} from '../../server/app/module/release/lib/ssh_executor.ts';

/**
 * ssh_executor（ssh2 纯 JS 实现）黑盒测试：进程内真实 ssh2.Server 监听 127.0.0.1 随机端口，
 * 覆盖 exec / stdin 流转发 / SFTP 上传续传 / TOFU 主机指纹 / 连接复用 / 超时与截断。
 * 不依赖外部网络与真实服务器，afterEach 关闭全部连接与监听端口。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SERVER_DIR = path.join(REPO_ROOT, 'server');
const requireFromServer = createRequire(path.join(SERVER_DIR, 'package.json'));
const ssh2 = requireFromServer('ssh2');
const { Server, utils } = ssh2;
const { OPEN_MODE, STATUS_CODE } = utils.sftp;

const cleanupFns = [];
const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-ssh2-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  closeAllSshConnections();
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop();
    try {
      await fn();
    } catch {
      // 忽略清理异常
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 忽略清理异常
    }
  }
  closeAllSshConnections();
});

/**
 * ssh2@1.17.0 的 utils.generateKeyPairSync('ed25519') 偶发产出 parseKey 无法解析的畸形密钥，
 * 测试夹具循环重试直到生成公私钥均可解析且 blob 一致的有效密钥对。
 */
function generateSshKeyPair() {
  for (let i = 0; i < 100; i += 1) {
    const pair = utils.generateKeyPairSync('ed25519');
    const priv = utils.parseKey(pair.private);
    const pub = utils.parseKey(pair.public);
    if (
      priv &&
      typeof priv.getPublicSSH === 'function' &&
      pub &&
      typeof pub.getPublicSSH === 'function' &&
      priv.getPublicSSH().equals(pub.getPublicSSH())
    ) {
      return { ...pair, publicKey: pub, blob: priv.getPublicSSH() };
    }
  }
  throw new Error('无法生成有效 SSH 密钥对');
}

function fingerprintOfHostKey(hostKeyPair) {
  return `SHA256:${crypto.createHash('sha256').update(hostKeyPair.blob).digest('base64').replace(/=+$/g, '')}`;
}

function applyRemoteWrite(files, filePath, offset, data) {
  let buf = files.get(filePath) ?? Buffer.alloc(0);
  const end = offset + data.length;
  if (end > buf.length) {
    const next = Buffer.alloc(end);
    buf.copy(next, 0, 0, buf.length);
    buf = next;
  }
  data.copy(buf, offset);
  files.set(filePath, buf);
}

async function createHarness(options = {}) {
  const hostKey = options.hostKey ?? generateSshKeyPair();
  const clientKey = options.clientKey ?? generateSshKeyPair();
  const allowedPassword = options.password === undefined ? 'tester-secret' : options.password;
  const allowedUsername = options.username ?? 'tester';
  const allowedPublic = options.allowPublicKey ? clientKey.publicKey : null;
  const hostFingerprint = fingerprintOfHostKey(hostKey);

  const state = {
    connections: 0,
    activeConnections: 0,
    authAttempts: 0,
    authSuccesses: 0,
    execs: [],
    execRequests: [],
    tempFiles: new Map(),
    sftpFiles: new Map(),
    sftpOpenEvents: [],
    sftpRequests: 0,
    uploadWrites: [],
    onExec: null,
    hangExecOpen: false,
    abortExecCommand: null,
    hangSftpOpen: false,
    rejectNextSession: false,
    rejectNextSftp: false,
    sftp: {
      ignoreWrites: false,
      stallWrites: false,
      dropAfterBytes: null,
      dropTriggered: false,
      statSizeOverride: null,
    },
  };
  const connections = new Set();
  let nextHandle = 1;

  const defaultExec = ({ stdin, stream }) => {
    stream.write(stdin);
    stream.exit(0);
    stream.end();
  };

  const server = new Server({ hostKeys: [hostKey.private] }, (connection) => {
    state.connections += 1;
    state.activeConnections += 1;
    connections.add(connection);
    connection.on('close', () => {
      state.activeConnections -= 1;
      connections.delete(connection);
    });
    connection.on('error', () => undefined);
    connection.on('authentication', (ctx) => {
      state.authAttempts += 1;
      if (ctx.username !== allowedUsername) return ctx.reject();
      if (ctx.method === 'password' && allowedPassword !== null && ctx.password === allowedPassword) {
        state.authSuccesses += 1;
        return ctx.accept();
      }
      if (ctx.method === 'publickey' && allowedPublic) {
        const keyOk =
          Boolean(ctx.key) &&
          ctx.key.algo === allowedPublic.type &&
          Buffer.compare(ctx.key.data, allowedPublic.getPublicSSH()) === 0;
        const sigOk = !ctx.signature || allowedPublic.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true;
        if (keyOk && sigOk) {
          // 无签名请求仅表示 publickey 探测（PK_OK），真正认证成功以带签名的请求为准
          if (ctx.signature) state.authSuccesses += 1;
          return ctx.accept();
        }
      }
      return ctx.reject();
    });
    connection.on('ready', () => {
      connection.on('session', (accept, reject) => {
        if (state.rejectNextSession) {
          state.rejectNextSession = false;
          reject();
          return;
        }
        const session = accept();
        session.on('exec', (acceptExec, _rejectExec, info) => {
          state.execRequests.push(info.command);
          if (state.abortExecCommand && info.command === state.abortExecCommand) {
            // 模拟服务端收到 exec 请求后直接断开连接（在回复 exec 成功之前）
            try {
              if (connection._sock && typeof connection._sock.destroy === 'function') connection._sock.destroy();
              else connection.end();
            } catch {
              // 忽略断链异常
            }
            return;
          }
          if (state.hangExecOpen) return;
          const stream = acceptExec();
          const chunks = [];
          let handled = false;
          stream.on('error', () => undefined);
          stream.stderr.on('error', () => undefined);
          const finish = () => {
            if (handled) return;
            handled = true;
            const stdin = Buffer.concat(chunks);
            state.execs.push({ command: info.command, stdin });
            const handler = state.onExec || defaultExec;
            try {
              handler({ command: info.command, stdin, stream, state });
            } catch (err) {
              try {
                stream.stderr.write(String(err?.message || err));
                stream.exit(1);
                stream.end();
              } catch {
                // 忽略响应失败
              }
            }
          };
          stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          stream.on('end', finish);
        });
        session.on('sftp', (acceptSftp, rejectSftp) => {
          state.sftpRequests += 1;
          if (state.rejectNextSftp) {
            state.rejectNextSftp = false;
            rejectSftp();
            return;
          }
          if (state.hangSftpOpen) return;
          const sftp = acceptSftp();
          const openFiles = new Map();
          sftp.on('error', () => undefined);
          sftp.on('OPEN', (reqid, filename, flags) => {
            state.sftpOpenEvents.push({ path: filename, flags, writeCount: state.uploadWrites.length });
            let buf = state.sftpFiles.get(filename) ?? null;
            if (flags & OPEN_MODE.TRUNC) {
              buf = Buffer.alloc(0);
            } else if (buf === null) {
              if (!(flags & OPEN_MODE.CREAT)) {
                sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
                return;
              }
              buf = Buffer.alloc(0);
            }
            state.sftpFiles.set(filename, buf);
            const handle = Buffer.alloc(4);
            handle.writeUInt32BE(nextHandle++, 0);
            openFiles.set(handle.readUInt32BE(0), { path: filename });
            sftp.handle(reqid, handle);
          });
          sftp.on('WRITE', (reqid, handle, offset, data) => {
            const id = handle.length === 4 ? handle.readUInt32BE(0) : -1;
            const file = openFiles.get(id);
            if (!file) {
              sftp.status(reqid, STATUS_CODE.FAILURE);
              return;
            }
            if (state.sftp.stallWrites) return;
            if (state.sftp.ignoreWrites) {
              sftp.status(reqid, STATUS_CODE.OK);
              return;
            }
            const chunk = Buffer.from(data);
            applyRemoteWrite(state.sftpFiles, file.path, offset, chunk);
            state.uploadWrites.push({ path: file.path, offset, length: chunk.length });
            if (state.sftp.dropAfterBytes !== null && !state.sftp.dropTriggered) {
              const totalWritten = state.uploadWrites.reduce((sum, item) => sum + item.length, 0);
              if (totalWritten >= state.sftp.dropAfterBytes) {
                state.sftp.dropTriggered = true;
                try {
                  if (connection._sock && typeof connection._sock.destroy === 'function') connection._sock.destroy();
                  else connection.end();
                } catch {
                  // 忽略断链异常
                }
                return;
              }
            }
            sftp.status(reqid, STATUS_CODE.OK);
          });
          sftp.on('CLOSE', (reqid, handle) => {
            if (handle.length === 4) openFiles.delete(handle.readUInt32BE(0));
            sftp.status(reqid, STATUS_CODE.OK);
          });
          const onStat = (reqid, filename) => {
            const buf = state.sftpFiles.get(filename);
            if (!buf) {
              sftp.status(reqid, STATUS_CODE.NO_SUCH_FILE);
              return;
            }
            const size = state.sftp.statSizeOverride ? state.sftp.statSizeOverride(buf.length) : buf.length;
            sftp.attrs(reqid, {
              mode: 0o100644,
              uid: 0,
              gid: 0,
              size,
              atime: Date.now(),
              mtime: Date.now(),
            });
          };
          sftp.on('STAT', onStat);
          sftp.on('LSTAT', onStat);
          sftp.on('FSETSTAT', (reqid) => sftp.status(reqid, STATUS_CODE.OK));
          sftp.on('SETSTAT', (reqid) => sftp.status(reqid, STATUS_CODE.OK));
        });
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const port = server.address().port;

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    closeAllSshConnections();
    for (const connection of connections) {
      try {
        if (typeof connection.destroy === 'function') connection.destroy();
        else if (typeof connection.end === 'function') connection.end();
      } catch {
        // 忽略
      }
    }
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      try {
        server.close(finish);
      } catch {
        finish();
      }
      const timer = setTimeout(finish, 1000);
      if (typeof timer.unref === 'function') timer.unref();
    });
  };
  cleanupFns.push(close);

  const makeTarget = (overrides = {}) => ({
    host: '127.0.0.1',
    sshPort: port,
    username: allowedUsername,
    authType: 'password',
    secret: allowedPassword ?? '',
    ...overrides,
  });

  const rekey = async () => {
    const list = [...connections];
    if (list.length !== 1) throw new Error(`rekey 需要唯一连接，当前 ${list.length}`);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('rekey 超时')), 3000);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        list[0].rekey((err) => {
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        });
      } catch (err) {
        clearTimeout(timer);
        reject(err);
      }
    });
  };

  const triggerRekey = () => {
    const list = [...connections];
    if (list.length !== 1) throw new Error(`rekey 需要唯一连接，当前 ${list.length}`);
    list[0].rekey();
  };

  const replaceHostKey = (newHostKey) => {
    const parsed = utils.parseKey(newHostKey.private);
    if (!parsed || parsed instanceof Error) throw new Error('无法解析替换主机密钥');
    const list = [...connections];
    if (list.length !== 1) throw new Error(`替换主机密钥需要唯一连接，当前 ${list.length}`);
    const hostKeys = list[0]._protocol && list[0]._protocol._hostKeys;
    if (!hostKeys || typeof hostKeys !== 'object') throw new Error('无法访问服务端 hostKeys');
    for (const algo of Object.keys(hostKeys)) {
      hostKeys[algo] = parsed;
    }
  };

  return {
    port,
    state,
    hostFingerprint,
    clientKey,
    makeTarget,
    close,
    rekey,
    triggerRekey,
    replaceHostKey,
  };
}

async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('waitFor timeout');
}

describe('ssh_executor（ssh2 纯 JS 实现）', () => {
  test('runSsh：脚本经 stdin 传给 bash -s，args 经 shq 转义；password / publickey 均可认证', async () => {
    const harness = await createHarness();
    harness.state.onExec = ({ command, stdin, stream }) => {
      stream.write(`CMD=${command}\n`);
      stream.write(`STDIN=${stdin.toString('utf8')}`);
      stream.stderr.write('stderr-line');
      stream.exit(0);
      stream.end();
    };
    const res = await runSsh(harness.makeTarget(), {
      script: "echo 'hi'\n",
      args: ['release-1', "it's"],
    });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain(`CMD=bash -s -- ${shq('release-1')} ${shq("it's")}`);
    expect(res.stdout).toContain("STDIN=echo 'hi'\n");
    expect(res.stderr).toBe('stderr-line');
    expect(harness.state.execs[0].command).toBe(`bash -s -- ${shq('release-1')} ${shq("it's")}`);
    expect(harness.state.execs[0].stdin.toString('utf8')).toBe("echo 'hi'\n");

    const keyHarness = await createHarness({ allowPublicKey: true });
    const keyRes = await runSsh(keyHarness.makeTarget({ authType: 'key', secret: keyHarness.clientKey.private }), {
      script: "printf 'ok\\n'\n",
    });
    expect(keyRes.code).toBe(0);
    expect(keyRes.stdout).toBe("printf 'ok\\n'\n");
    expect(keyHarness.state.authSuccesses).toBe(1);
  });

  test('runSshRaw：Buffer 与 Readable stdin、stdoutFile、allowNonZero 与非 0 错误脱敏', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget();
    harness.state.onExec = ({ stdin, stream }) => {
      stream.write(Buffer.concat([Buffer.from('echo:'), stdin]));
      stream.exit(0);
      stream.end();
    };
    const bufRes = await runSshRaw(target, { remoteCommand: 'cat', stdin: Buffer.from('buf-data') });
    expect(bufRes.stdout).toBe('echo:buf-data');

    const readable = Readable.from([Buffer.from('part-1:'), Buffer.from('part-2')]);
    const streamRes = await runSshRaw(target, { remoteCommand: 'cat', stdin: readable });
    expect(streamRes.stdout).toBe('echo:part-1:part-2');

    const tmpDir = makeTempDir();
    const stdoutFile = path.join(tmpDir, 'nested', 'out.bin');
    harness.state.onExec = ({ stream }) => {
      stream.write('file-content');
      stream.stderr.write('ignored-stderr');
      stream.exit(0);
      stream.end();
    };
    const fileRes = await runSshRaw(target, { remoteCommand: 'dump', stdoutFile });
    expect(fileRes.stdout).toBe('');
    expect(fileRes.stderr).toBe('ignored-stderr');
    expect(fs.readFileSync(stdoutFile, 'utf8')).toBe('file-content');

    const secret = 'TopSecret-Pass-9876';
    const secretHarness = await createHarness({ password: secret });
    const secretTarget = secretHarness.makeTarget();
    secretHarness.state.onExec = ({ stream }) => {
      stream.write('out-body');
      stream.stderr.write(`failure with ${secret}`);
      stream.exit(3);
      stream.end();
    };
    const nonZero = await runSshRaw(secretTarget, {
      remoteCommand: 'fail',
      allowNonZero: true,
      timeoutMs: 5000,
    });
    expect(nonZero).toMatchObject({ code: 3, stdout: 'out-body' });
    expect(nonZero.stderr).toContain(secret);

    let thrown = null;
    try {
      await runSshRaw(secretTarget, { remoteCommand: 'fail', timeoutMs: 5000 });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeTruthy();
    expect(thrown.status).toBe(502);
    expect(thrown.message).toContain('SSH 执行失败（退出码 3）');
    expect(thrown.message).not.toContain(secret);
    expect(thrown.message).toContain('***');
  });

  test('runSshNode：无 input 直接经 stdin 传脚本；带 input 使用远端 0600 临时 .cjs 并在结束后清理', async () => {
    const harness = await createHarness();
    harness.state.onExec = ({ command, stdin, stream, state }) => {
      if (command === 'node --input-type=commonjs') {
        stream.write(`direct:${stdin.toString('utf8')}`);
        stream.exit(0);
        stream.end();
        return;
      }
      const catMatch = command.match(/^cat > '([^']+)' && chmod 600 '([^']+)'$/);
      if (catMatch) {
        state.tempFiles.set(catMatch[1], Buffer.from(stdin));
        stream.exit(0);
        stream.end();
        return;
      }
      const nodeMatch = command.match(/^node '([^']+)'$/);
      if (nodeMatch) {
        const stored = state.tempFiles.get(nodeMatch[1]);
        stream.write(
          JSON.stringify({
            script: stored ? stored.toString('utf8') : null,
            input: stdin.toString('utf8'),
          }),
        );
        stream.exit(0);
        stream.end();
        return;
      }
      const rmMatch = command.match(/^rm -f -- '([^']+)'$/);
      if (rmMatch) {
        state.tempFiles.delete(rmMatch[1]);
        stream.exit(0);
        stream.end();
        return;
      }
      stream.stderr.write(`unexpected command: ${command}`);
      stream.exit(9);
      stream.end();
    };

    const target = harness.makeTarget();
    const direct = await runSshNode(target, {
      script: 'console.log(process.argv.slice(1));',
      args: ['a"b', '<x>'],
    });
    expect(direct.stdout).toContain('process.argv.splice(1, 0, ...["a\\"b","\\u003cx>"]);');
    expect(direct.stdout).toContain('console.log(process.argv.slice(1));');
    expect(harness.state.execs[0].command).toBe('node --input-type=commonjs');

    const withInput = await runSshNode(target, {
      script: 'console.log("hi");',
      args: ['arg1'],
      input: '{"k":1}',
    });
    const parsed = JSON.parse(withInput.stdout);
    expect(parsed.script).toContain('process.argv.splice(1, 0, ...["arg1"]);');
    expect(parsed.script).toContain('console.log("hi");');
    expect(parsed.input).toBe('{"k":1}');
    const commands = harness.state.execs.map((item) => item.command);
    expect(commands.some((cmd) => /^cat > '\/tmp\/\.lc-node-[0-9a-f]+\.cjs' && chmod 600 /.test(cmd))).toBe(true);
    expect(commands.some((cmd) => /^node '\/tmp\/\.lc-node-[0-9a-f]+\.cjs'$/.test(cmd))).toBe(true);
    expect(commands.some((cmd) => /^rm -f -- '\/tmp\/\.lc-node-[0-9a-f]+\.cjs'$/.test(cmd))).toBe(true);
    expect(harness.state.tempFiles.size).toBe(0);
    // 同一目标多次 exec 复用同一连接
    expect(harness.state.connections).toBe(1);
  });

  test('openSshStream：流式返回 stdout 且正常结束 resolve；非 0 退出码 reject', async () => {
    const harness = await createHarness();
    harness.state.onExec = ({ stream }) => {
      stream.write('ABC');
      setTimeout(() => {
        try {
          stream.write('DEF');
          stream.exit(0);
          stream.end();
        } catch {
          // 忽略
        }
      }, 30);
    };
    const opened = await openSshStream(harness.makeTarget(), "cat -- '/opt/backup.sql'");
    const chunks = [];
    const streamEnded = new Promise((resolve, reject) => {
      opened.stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      opened.stream.on('end', resolve);
      opened.stream.on('error', reject);
    });
    await opened.done;
    // done 仅表示远端通道结束；需等待消费流排空后再校验完整内容
    await streamEnded;
    expect(Buffer.concat(chunks).toString('utf8')).toBe('ABCDEF');
    expect(harness.state.execs[0].command).toBe("cat -- '/opt/backup.sql'");

    harness.state.onExec = ({ stream }) => {
      stream.write('partial');
      stream.exit(7);
      stream.end();
    };
    const failed = await openSshStream(harness.makeTarget(), 'cat -- /missing');
    failed.stream.resume();
    await expect(failed.done).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining('SSH 下载中断（退出码 7）'),
    });
  });

  test('TOFU 主机指纹：首次学习并持久化、指纹匹配成功、不匹配/持久化失败拒绝且不发送凭据、错误不含 secret', async () => {
    const harness = await createHarness();
    const secret = 'SuperSecret-Value-123';
    const secretHarness = await createHarness({ password: secret });
    const wrongFingerprint = `SHA256:${'A'.repeat(43)}`;
    let learned = [];
    const firstTarget = secretHarness.makeTarget({
      hostKeyFingerprint: null,
      onHostKeyLearned: async (fp) => {
        learned.push(fp);
      },
    });
    await runSsh(firstTarget, { script: "printf 'ok\\n'\n" });
    expect(learned).toEqual([secretHarness.hostFingerprint]);
    // TOFU 学习结果只持久化到 entry/回调，不回写调用方 target
    expect(firstTarget.hostKeyFingerprint).toBeNull();

    // 指纹匹配：成功且不再调用学习回调
    closeAllSshConnections();
    let called = 0;
    const matchedTarget = secretHarness.makeTarget({
      hostKeyFingerprint: secretHarness.hostFingerprint,
      onHostKeyLearned: () => {
        called += 1;
      },
    });
    const okRes = await runSsh(matchedTarget, { script: "printf 'ok\\n'\n" });
    expect(okRes.code).toBe(0);
    expect(called).toBe(0);

    // 指纹不匹配：拒绝连接、错误含期望/实际指纹与重置提示、不泄露 secret、绝不发送凭据
    closeAllSshConnections();
    secretHarness.state.authAttempts = 0;
    const mismatchTarget = secretHarness.makeTarget({
      hostKeyFingerprint: wrongFingerprint,
      onHostKeyLearned: () => {
        throw new Error('should not learn');
      },
    });
    let mismatchErr = null;
    try {
      await runSsh(mismatchTarget, { script: "printf 'ok\\n'\n" });
    } catch (err) {
      mismatchErr = err;
    }
    expect(mismatchErr).toBeTruthy();
    expect(mismatchErr.status).toBe(502);
    expect(mismatchErr.message).toContain(wrongFingerprint);
    expect(mismatchErr.message).toContain(secretHarness.hostFingerprint);
    expect(mismatchErr.message).toContain('不匹配');
    expect(mismatchErr.message).toContain('重置');
    expect(mismatchErr.message).not.toContain(secret);
    expect(secretHarness.state.authAttempts).toBe(0);

    // 首次学习持久化失败（fail-closed）：拒绝连接且未进入认证
    closeAllSshConnections();
    secretHarness.state.authAttempts = 0;
    const failingLearnTarget = secretHarness.makeTarget({
      hostKeyFingerprint: null,
      onHostKeyLearned: async () => {
        throw new Error('db unavailable');
      },
    });
    let learnErr = null;
    try {
      await runSsh(failingLearnTarget, { script: "printf 'ok\\n'\n" });
    } catch (err) {
      learnErr = err;
    }
    expect(learnErr).toBeTruthy();
    expect(learnErr.status).toBe(502);
    expect(learnErr.message).toContain('持久化失败');
    expect(learnErr.message).not.toContain(secret);
    expect(secretHarness.state.authAttempts).toBe(0);
    expect(harness.state.connections).toBe(0);
  });

  test('TOFU 不回写调用方 target：冻结 target 可执行且后续复用已学习指纹的连接', async () => {
    const harness = await createHarness();
    harness.state.onExec = ({ command, stream }) => {
      stream.write(`ok:${command}`);
      stream.exit(0);
      stream.end();
    };
    const learned = [];
    const frozenTarget = Object.freeze({
      ...harness.makeTarget({ hostKeyFingerprint: null }),
      onHostKeyLearned: async (fp) => {
        learned.push(fp);
      },
    });
    const first = await runSshRaw(frozenTarget, { remoteCommand: 'first', timeoutMs: 5000 });
    expect(first).toMatchObject({ code: 0, stdout: 'ok:first' });
    expect(frozenTarget.hostKeyFingerprint).toBeNull();
    expect(learned).toEqual([harness.hostFingerprint]);
    expect(harness.state.connections).toBe(1);
    expect(harness.state.authSuccesses).toBe(1);

    const second = await runSshRaw(frozenTarget, { remoteCommand: 'second', timeoutMs: 5000 });
    expect(second).toMatchObject({ code: 0, stdout: 'ok:second' });
    expect(frozenTarget.hostKeyFingerprint).toBeNull();
    expect(learned).toEqual([harness.hostFingerprint]);
    expect(harness.state.connections).toBe(1);
    expect(harness.state.authSuccesses).toBe(1);
    expect(harness.state.execs.map((item) => item.command)).toEqual(['first', 'second']);
  });

  test('连接复用：同目标多次 exec 复用单连接；closeAllSshConnections 后重建', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({
      hostKeyFingerprint: harness.hostFingerprint,
    });
    const first = await runSsh(target, { script: "printf 'a\\n'\n" });
    const second = await runSsh(harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint }), {
      script: "printf 'b\\n'\n",
    });
    expect(first.stdout).toBe("printf 'a\\n'\n");
    expect(second.stdout).toBe("printf 'b\\n'\n");
    expect(harness.state.connections).toBe(1);
    expect(harness.state.authSuccesses).toBe(1);
    expect(harness.state.execs.length).toBe(2);

    closeAllSshConnections();
    await waitFor(() => harness.state.activeConnections === 0);
    // 旧连接已关闭时，未学习旧指纹的新连接会重新握手；匹配指纹目标建立第二条连接
    const third = await runSsh(harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint }), {
      script: "printf 'c\\n'\n",
    });
    expect(third.stdout).toBe("printf 'c\\n'\n");
    expect(harness.state.connections).toBe(2);
  });

  test('超时销毁通道并剔除连接；输出按 maxOutputBytes 截断', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    harness.state.onExec = () => {
      // 挂起不响应，触发客户端超时
    };
    const startedAt = Date.now();
    let timeoutErr = null;
    try {
      await runSshRaw(target, { remoteCommand: 'sleep 100', timeoutMs: 150 });
    } catch (err) {
      timeoutErr = err;
    }
    expect(timeoutErr).toBeTruthy();
    expect(timeoutErr.status).toBe(502);
    expect(timeoutErr.message).toContain('SSH 连接或执行超时');
    expect(Date.now() - startedAt).toBeLessThan(5000);
    await waitFor(() => harness.state.activeConnections === 0);

    harness.state.onExec = ({ stream }) => {
      stream.write(Buffer.alloc(100, 'x'));
      stream.stderr.write(Buffer.alloc(100, 'y'));
      stream.exit(0);
      stream.end();
    };
    const recovered = await runSshRaw(target, { remoteCommand: 'echo', maxOutputBytes: 10, timeoutMs: 5000 });
    expect(recovered.stdout).toBe('xxxxxxxxxx');
    expect(recovered.stderr).toBe('yyyyyyyyyy');
    expect(harness.state.connections).toBe(2);
  });

  test('uploadSshFile：进度回调、远端 stat 大小校验、断点续传、超限重传与已完整跳过', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    const tmpDir = makeTempDir();
    const size = 160 * 1024 + 123;
    const content = Buffer.alloc(size);
    for (let i = 0; i < size; i += 1) content[i] = i % 251;
    const localFile = path.join(tmpDir, 'pkg.tar.gz');
    fs.writeFileSync(localFile, content);

    const remotePath = '/opt/lingcraft/incoming/task-1.tar.gz';
    const progress = [];
    await uploadSshFile(target, localFile, remotePath, {
      timeoutMs: 30_000,
      onProgress: (transferred, total) => progress.push({ transferred, total }),
    });
    expect(harness.state.sftpFiles.get(remotePath).equals(content)).toBe(true);
    expect(progress.length).toBeGreaterThan(1);
    let prev = -1;
    for (const item of progress) {
      expect(item.total).toBe(size);
      expect(item.transferred).toBeGreaterThanOrEqual(prev);
      prev = item.transferred;
    }
    expect(progress[progress.length - 1]).toEqual({ transferred: size, total: size });
    const openEvent = harness.state.sftpOpenEvents.find((ev) => ev.path === remotePath);
    expect(openEvent.flags & OPEN_MODE.TRUNC).not.toBe(0);

    // 断点续传：远端已有部分前缀 → 从偏移续传/追加（OPEN 不带 TRUNC，'r+'）
    const resumePath = '/opt/lingcraft/incoming/resume.tar.gz';
    const prefixLen = 40 * 1024 + 7;
    harness.state.sftpFiles.set(resumePath, Buffer.from(content.subarray(0, prefixLen)));
    harness.state.uploadWrites.length = 0;
    harness.state.sftpOpenEvents.length = 0;
    const resumeProgress = [];
    await uploadSshFile(target, localFile, resumePath, {
      timeoutMs: 30_000,
      onProgress: (transferred, total) => resumeProgress.push({ transferred, total }),
    });
    expect(harness.state.sftpFiles.get(resumePath).equals(content)).toBe(true);
    const resumeWrites = harness.state.uploadWrites.filter((w) => w.path === resumePath);
    expect(resumeWrites.length).toBeGreaterThan(0);
    expect(resumeWrites[0].offset).toBe(prefixLen);
    const resumeOpen = harness.state.sftpOpenEvents.find((ev) => ev.path === resumePath);
    expect(resumeOpen.flags & OPEN_MODE.TRUNC).toBe(0);
    expect(resumeOpen.flags & OPEN_MODE.WRITE).not.toBe(0);
    expect(resumeProgress[0].transferred).toBe(prefixLen);
    expect(resumeProgress[resumeProgress.length - 1]).toEqual({ transferred: size, total: size });

    // 远端文件比本地大：异常情况从 0 重传（截断覆盖）
    const largerPath = '/opt/lingcraft/incoming/larger.tar.gz';
    harness.state.sftpFiles.set(largerPath, Buffer.alloc(size + 500, 0xaa));
    harness.state.uploadWrites.length = 0;
    harness.state.sftpOpenEvents.length = 0;
    await uploadSshFile(target, localFile, largerPath, { timeoutMs: 30_000 });
    expect(harness.state.sftpFiles.get(largerPath).equals(content)).toBe(true);
    const largerWrites = harness.state.uploadWrites.filter((w) => w.path === largerPath);
    expect(largerWrites[0].offset).toBe(0);
    const largerOpen = harness.state.sftpOpenEvents.find((ev) => ev.path === largerPath);
    expect(largerOpen.flags & OPEN_MODE.TRUNC).not.toBe(0);

    // 远端已完整（大小一致）：直接校验通过，不重复写
    const donePath = '/opt/lingcraft/incoming/done.tar.gz';
    harness.state.sftpFiles.set(donePath, Buffer.from(content));
    harness.state.uploadWrites.length = 0;
    const doneProgress = [];
    await uploadSshFile(target, localFile, donePath, {
      timeoutMs: 30_000,
      onProgress: (transferred, total) => doneProgress.push({ transferred, total }),
    });
    expect(harness.state.uploadWrites.filter((w) => w.path === donePath).length).toBe(0);
    expect(doneProgress[doneProgress.length - 1]).toEqual({ transferred: size, total: size });
  });

  test('uploadSshFile：上传中途断链后重连按残留偏移续传成功', async () => {
    const harness = await createHarness();
    harness.state.sftp.dropAfterBytes = 80 * 1024;
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    const tmpDir = makeTempDir();
    const size = 220 * 1024;
    const content = Buffer.alloc(size);
    for (let i = 0; i < size; i += 1) content[i] = (i * 7) % 251;
    const localFile = path.join(tmpDir, 'drop.tar.gz');
    fs.writeFileSync(localFile, content);
    const remotePath = '/incoming/drop.tar.gz';
    const progress = [];
    await uploadSshFile(target, localFile, remotePath, {
      timeoutMs: 30_000,
      onProgress: (transferred, total) => progress.push({ transferred, total }),
    });
    expect(harness.state.sftpFiles.get(remotePath).equals(content)).toBe(true);
    expect(harness.state.connections).toBe(2);
    const opens = harness.state.sftpOpenEvents.filter((ev) => ev.path === remotePath);
    expect(opens.length).toBe(2);
    expect(opens[0].flags & OPEN_MODE.TRUNC).not.toBe(0);
    expect(opens[1].flags & OPEN_MODE.TRUNC).toBe(0);
    expect(opens[1].flags & OPEN_MODE.WRITE).not.toBe(0);
    // 第二次尝试首条写入偏移应等于断链时远端已落盘前缀长度
    const firstAttemptWrites = harness.state.uploadWrites.slice(0, opens[1].writeCount);
    const remotePrefixBytes = firstAttemptWrites.reduce((sum, item) => sum + item.length, 0);
    expect(remotePrefixBytes).toBeGreaterThan(0);
    expect(remotePrefixBytes).toBeLessThan(size);
    const secondAttemptWrites = harness.state.uploadWrites.slice(opens[1].writeCount);
    expect(secondAttemptWrites.length).toBeGreaterThan(0);
    expect(secondAttemptWrites[0].offset).toBe(remotePrefixBytes);
    expect(progress[progress.length - 1]).toEqual({ transferred: size, total: size });
  });

  test('uploadSshFile：远端大小校验失败重试一次后抛 502（不把半包当成功）', async () => {
    const harness = await createHarness();
    harness.state.sftp.ignoreWrites = true;
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    const tmpDir = makeTempDir();
    const localFile = path.join(tmpDir, 'bad.tar.gz');
    fs.writeFileSync(localFile, Buffer.alloc(32 * 1024, 0x5a));
    const remotePath = '/incoming/bad.tar.gz';
    let err = null;
    try {
      await uploadSshFile(target, localFile, remotePath, { timeoutMs: 10_000 });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeTruthy();
    expect(err.status).toBe(502);
    expect(err.message).toContain('SFTP 上传校验失败');
    expect(err.message).toContain('不一致');
    const opens = harness.state.sftpOpenEvents.filter((ev) => ev.path === remotePath);
    expect(opens.length).toBe(2);
    expect(harness.state.sftpFiles.get(remotePath).length).toBe(0);
  });

  test('uploadSshFile：超时销毁会话并剔除连接', async () => {
    const harness = await createHarness();
    harness.state.sftp.stallWrites = true;
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    const tmpDir = makeTempDir();
    const localFile = path.join(tmpDir, 'stall.tar.gz');
    fs.writeFileSync(localFile, Buffer.alloc(64 * 1024, 0x33));
    const startedAt = Date.now();
    let err = null;
    try {
      await uploadSshFile(target, localFile, '/incoming/stall.tar.gz', { timeoutMs: 200 });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeTruthy();
    expect(err.status).toBe(502);
    expect(err.message).toContain('SFTP 上传超时');
    expect(Date.now() - startedAt).toBeLessThan(5000);
    await waitFor(() => harness.state.activeConnections === 0);
  });

  test('单通道超时仅销毁该通道并延迟退役连接，同连接并发长通道仍完成', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    let markSlowStarted;
    let markLongStarted;
    let releaseLong;
    const slowStarted = new Promise((resolve) => {
      markSlowStarted = resolve;
    });
    const longStarted = new Promise((resolve) => {
      markLongStarted = resolve;
    });
    const longGate = new Promise((resolve) => {
      releaseLong = resolve;
    });
    harness.state.onExec = ({ command, stream }) => {
      if (command === 'slow') {
        markSlowStarted();
        return;
      }
      if (command === 'long') {
        markLongStarted();
        void longGate.then(() => {
          try {
            stream.write('long-ok');
            stream.exit(0);
            stream.end();
          } catch {
            // 忽略
          }
        });
        return;
      }
      stream.write(`ok:${command}`);
      stream.exit(0);
      stream.end();
    };
    // 先预热连接确保池中已有 ready 连接，超时预算不再受握手耗时影响
    const warm = await runSshRaw(target, { remoteCommand: 'warm', timeoutMs: 5000 });
    expect(warm.stdout).toBe('ok:warm');
    expect(harness.state.connections).toBe(1);

    const slowPromise = runSshRaw(target, { remoteCommand: 'slow', timeoutMs: 800 }).then(
      () => null,
      (err) => err,
    );
    // 等 slow 已在服务端执行（租约与通道均已建立）后再发起 long
    await slowStarted;
    const longPromise = runSshRaw(target, { remoteCommand: 'long', timeoutMs: 5000 });
    // 等 long 也已在服务端执行，确保 slow 超时期间 long 处于在途状态
    await longStarted;
    const slowErr = await slowPromise;
    expect(slowErr).toBeTruthy();
    expect(slowErr.status).toBe(502);
    expect(slowErr.message).toContain('SSH 连接或执行超时');
    expect(harness.state.activeConnections).toBe(1);
    releaseLong();
    const longRes = await longPromise;
    expect(longRes).toMatchObject({ code: 0, stdout: 'long-ok' });
    expect(harness.state.connections).toBe(1);
    await waitFor(() => harness.state.activeConnections === 0);
    const next = await runSshRaw(target, { remoteCommand: 'after', timeoutMs: 2000 });
    expect(next.stdout).toBe('ok:after');
    expect(harness.state.connections).toBe(2);
  });

  test('openSshStream：消费方提前 destroy 时结算 done、释放通道且连接可继续复用', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    harness.state.onExec = ({ command, stream }) => {
      if (command === 'stream') {
        stream.write('chunk-1');
        return;
      }
      stream.write(`ok:${command}`);
      stream.exit(0);
      stream.end();
    };
    const opened = await openSshStream(target, 'stream');
    opened.stream.destroy();
    const doneErr = await Promise.race([
      opened.done.then(
        () => null,
        (err) => err,
      ),
      new Promise((_, reject) => setTimeout(() => reject(new Error('done 未结算')), 3000)),
    ]);
    expect(doneErr).toBeTruthy();
    expect(doneErr.status).toBe(502);
    expect(doneErr.message).toContain('客户端已关闭');
    const next = await runSshRaw(target, { remoteCommand: 'after', timeoutMs: 2000 });
    expect(next.stdout).toBe('ok:after');
    expect(harness.state.connections).toBe(1);
    expect(harness.state.execs.length).toBe(2);
  });

  test('总超时覆盖连接握手与 TOFU 持久化等待，晚到连接不泄漏不产生未处理拒绝', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({
      hostKeyFingerprint: null,
      onHostKeyLearned: async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
      },
    });
    const startedAt = Date.now();
    let err = null;
    try {
      await runSshRaw(target, { remoteCommand: 'echo', timeoutMs: 20 });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeTruthy();
    expect(err.status).toBe(502);
    expect(err.message).toContain('SSH 连接或执行超时');
    expect(Date.now() - startedAt).toBeLessThan(2000);
    // 等待晚到的 TOFU 回调完成与连接就绪，随后关闭清理（不应出现未捕获异常）
    await new Promise((resolve) => setTimeout(resolve, 150));
    closeAllSshConnections();
    await waitFor(() => harness.state.activeConnections === 0);
  });

  test('TOFU 持久化回调期间连接被关闭时拒绝且不产生未处理拒绝', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({
      hostKeyFingerprint: null,
      onHostKeyLearned: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        closeAllSshConnections();
      },
    });
    let err = null;
    try {
      await runSshRaw(target, { remoteCommand: 'echo', timeoutMs: 1000 });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeTruthy();
    expect(err.status).toBe(502);
    expect(err.message).toContain('关闭');
    await waitFor(() => harness.state.activeConnections === 0);
  });

  test('总超时覆盖通道打开阶段：远端挂起不响应时按 deadline 超时并剔除连接', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    const first = await runSshRaw(target, { remoteCommand: 'warm', timeoutMs: 2000 });
    expect(first.code).toBe(0);
    expect(harness.state.connections).toBe(1);
    harness.state.hangExecOpen = true;
    const startedAt = Date.now();
    let err = null;
    try {
      await runSshRaw(target, { remoteCommand: 'hang', timeoutMs: 150 });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeTruthy();
    expect(err.status).toBe(502);
    expect(err.message).toContain('SSH 连接或执行超时');
    expect(Date.now() - startedAt).toBeLessThan(2000);
    await waitFor(() => harness.state.activeConnections === 0);
    harness.state.hangExecOpen = false;
    const recovered = await runSshRaw(target, { remoteCommand: 'after', timeoutMs: 2000 });
    expect(recovered.code).toBe(0);
    expect(harness.state.connections).toBe(2);
  });

  test('复用池失效连接在通道打开立即失败时自动重连重试一次', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    const first = await runSshRaw(target, { remoteCommand: 'first', timeoutMs: 2000 });
    expect(first.code).toBe(0);
    expect(harness.state.connections).toBe(1);
    harness.state.rejectNextSession = true;
    const second = await runSshRaw(target, { remoteCommand: 'second', timeoutMs: 2000 });
    expect(second.code).toBe(0);
    expect(harness.state.connections).toBe(2);
    expect(harness.state.rejectNextSession).toBe(false);
    expect(harness.state.execs.length).toBe(2);
  });

  test('SFTP 复用池失效连接在会话打开立即失败时自动重连重试一次', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    const tmpDir = makeTempDir();
    const localFile = path.join(tmpDir, 'retry.tar.gz');
    fs.writeFileSync(localFile, Buffer.alloc(8 * 1024, 0x11));
    await uploadSshFile(target, localFile, '/incoming/first.tar.gz', { timeoutMs: 5000 });
    expect(harness.state.connections).toBe(1);
    harness.state.rejectNextSftp = true;
    await uploadSshFile(target, localFile, '/incoming/second.tar.gz', { timeoutMs: 5000 });
    expect(harness.state.connections).toBe(2);
    expect(harness.state.rejectNextSftp).toBe(false);
    expect(harness.state.sftpFiles.get('/incoming/second.tar.gz').length).toBe(8 * 1024);
  });

  test('uploadSshFile：主机指纹不匹配与认证失败不重试', async () => {
    const harness = await createHarness();
    const tmpDir = makeTempDir();
    const localFile = path.join(tmpDir, 'no-retry.tar.gz');
    fs.writeFileSync(localFile, Buffer.alloc(1024, 0x22));
    const wrongFp = `SHA256:${'C'.repeat(43)}`;
    let fpErr = null;
    try {
      await uploadSshFile(harness.makeTarget({ hostKeyFingerprint: wrongFp }), localFile, '/incoming/fp.tar.gz', {
        timeoutMs: 5000,
      });
    } catch (err) {
      fpErr = err;
    }
    expect(fpErr).toBeTruthy();
    expect(fpErr.status).toBe(502);
    expect(fpErr.message).toContain('主机密钥指纹不匹配');
    expect(harness.state.connections).toBe(1);
    expect(harness.state.authAttempts).toBe(0);

    let authErr = null;
    try {
      await uploadSshFile(
        harness.makeTarget({ secret: 'wrong-password', hostKeyFingerprint: harness.hostFingerprint }),
        localFile,
        '/incoming/auth.tar.gz',
        { timeoutMs: 5000 },
      );
    } catch (err) {
      authErr = err;
    }
    expect(authErr).toBeTruthy();
    expect(authErr.status).toBe(502);
    expect(harness.state.connections).toBe(2);
    expect(harness.state.sftpFiles.has('/incoming/auth.tar.gz')).toBe(false);
  });

  test('runSshRaw：stdoutFile 路径准备同步失败时释放通道且不退役健康连接', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    harness.state.onExec = ({ command, stream }) => {
      stream.write(`ok:${command}`);
      stream.exit(0);
      stream.end();
    };
    const warm = await runSshRaw(target, { remoteCommand: 'warm', timeoutMs: 2000 });
    expect(warm.stdout).toBe('ok:warm');
    expect(harness.state.connections).toBe(1);
    const tmpDir = makeTempDir();
    const blocker = path.join(tmpDir, 'blocker');
    fs.writeFileSync(blocker, 'not-a-dir');
    const startedAt = Date.now();
    let err = null;
    try {
      await runSshRaw(target, {
        remoteCommand: 'echo',
        stdoutFile: path.join(blocker, 'out.bin'),
        timeoutMs: 5000,
      });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeTruthy();
    expect(err.status).toBe(502);
    expect(err.message).toContain('写入本地文件失败');
    expect(Date.now() - startedAt).toBeLessThan(2000);
    const after = await runSshRaw(target, { remoteCommand: 'after', timeoutMs: 2000 });
    expect(after.stdout).toBe('ok:after');
    expect(harness.state.connections).toBe(1);
  });

  test('key 认证空 secret：无 SSH_AUTH_SOCK 清晰失败，存在时走 ssh-agent', async () => {
    const harness = await createHarness({ allowPublicKey: true });
    const target = harness.makeTarget({ authType: 'key', secret: '' });
    const prevAuthSock = process.env.SSH_AUTH_SOCK;
    try {
      delete process.env.SSH_AUTH_SOCK;
      let noAgentErr = null;
      try {
        await runSshRaw(target, { remoteCommand: 'echo', timeoutMs: 2000 });
      } catch (err) {
        noAgentErr = err;
      }
      expect(noAgentErr).toBeTruthy();
      expect(noAgentErr.status).toBe(502);
      expect(noAgentErr.message).toContain('未检测到 ssh-agent');
      expect(harness.state.connections).toBe(0);

      process.env.SSH_AUTH_SOCK =
        process.platform === 'win32'
          ? '\\\\.\\pipe\\lc-missing-ssh-agent'
          : path.join(os.tmpdir(), 'lc-missing-ssh-agent.sock');
      let agentErr = null;
      try {
        await runSshRaw(target, { remoteCommand: 'echo', timeoutMs: 5000 });
      } catch (err) {
        agentErr = err;
      }
      expect(agentErr).toBeTruthy();
      expect(agentErr.status).toBe(502);
      expect(agentErr.message).not.toContain('未检测到 ssh-agent');
      expect(harness.state.connections).toBeGreaterThanOrEqual(1);
    } finally {
      if (prevAuthSock === undefined) delete process.env.SSH_AUTH_SOCK;
      else process.env.SSH_AUTH_SOCK = prevAuthSock;
    }
  });

  test('hostVerifier：连接 ready 后 rekey 仍校验主机密钥；rekey 期间主机密钥变化被拒绝', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    const first = await runSshRaw(target, { remoteCommand: 'first', timeoutMs: 5000 });
    expect(first.code).toBe(0);
    expect(harness.state.connections).toBe(1);

    // ready 后触发 rekey：hostVerifier 必须继续调用 verify(true)，否则重键挂死
    await harness.rekey();
    const afterRekey = await runSshRaw(target, { remoteCommand: 'after-rekey', timeoutMs: 5000 });
    expect(afterRekey.code).toBe(0);
    expect(harness.state.connections).toBe(1);
    expect(harness.state.execs.map((item) => item.command)).toEqual(['first', 'after-rekey']);

    // rekey 期间服务端主机密钥变化：必须 fail-closed 拒绝并关闭旧连接
    const otherHost = generateSshKeyPair();
    harness.replaceHostKey(otherHost);
    harness.triggerRekey();
    await waitFor(() => harness.state.activeConnections === 0, 3000);

    // 后续连接按原指纹握手仍会因新主机密钥不匹配被拒绝，且不发送凭据
    const authBefore = harness.state.authAttempts;
    let mismatchErr = null;
    try {
      await runSshRaw(target, { remoteCommand: 'must-not-run', timeoutMs: 5000 });
    } catch (err) {
      mismatchErr = err;
    }
    expect(mismatchErr).toBeTruthy();
    expect(mismatchErr.status).toBe(502);
    expect(mismatchErr.message).toContain('主机密钥指纹不匹配');
    expect(mismatchErr.message).toContain(harness.hostFingerprint);
    expect(mismatchErr.message).toContain(fingerprintOfHostKey(otherHost));
    expect(harness.state.authAttempts).toBe(authBefore);
    expect(harness.state.execRequests).not.toContain('must-not-run');
  });

  test('uploadSshFile：SFTP 打开挂起超时返回 502、清理连接且不重试', async () => {
    const tmpDir = makeTempDir();
    const localFile = path.join(tmpDir, 'hang-sftp.tar.gz');
    fs.writeFileSync(localFile, Buffer.alloc(8 * 1024, 0x44));

    // 新建连接场景：SFTP 打开超时后连接必须退役清理，不能留在池中
    const freshHarness = await createHarness();
    freshHarness.state.hangSftpOpen = true;
    const startedAt = Date.now();
    let freshErr = null;
    try {
      await uploadSshFile(
        freshHarness.makeTarget({ hostKeyFingerprint: freshHarness.hostFingerprint }),
        localFile,
        '/incoming/hang-fresh.tar.gz',
        { timeoutMs: 1000 },
      );
    } catch (err) {
      freshErr = err;
    }
    expect(freshErr).toBeTruthy();
    expect(freshErr.status).toBe(502);
    expect(freshErr.message).toContain('SFTP 上传超时');
    expect(Date.now() - startedAt).toBeLessThan(4000);
    await waitFor(() => freshHarness.state.activeConnections === 0);
    expect(freshHarness.state.connections).toBe(1);
    expect(freshHarness.state.sftpRequests).toBe(1);
    expect(freshHarness.state.sftpOpenEvents.length).toBe(0);

    // 复用连接场景：SFTP 打开超时同样退役清理且不重试
    const reuseHarness = await createHarness();
    const reuseTarget = reuseHarness.makeTarget({ hostKeyFingerprint: reuseHarness.hostFingerprint });
    const warm = await runSshRaw(reuseTarget, { remoteCommand: 'warm', timeoutMs: 5000 });
    expect(warm.code).toBe(0);
    expect(reuseHarness.state.connections).toBe(1);
    reuseHarness.state.hangSftpOpen = true;
    let reuseErr = null;
    try {
      await uploadSshFile(reuseTarget, localFile, '/incoming/hang-reuse.tar.gz', { timeoutMs: 300 });
    } catch (err) {
      reuseErr = err;
    }
    expect(reuseErr).toBeTruthy();
    expect(reuseErr.status).toBe(502);
    expect(reuseErr.message).toContain('SFTP 上传超时');
    await waitFor(() => reuseHarness.state.activeConnections === 0);
    expect(reuseHarness.state.connections).toBe(1);
    expect(reuseHarness.state.sftpRequests).toBe(1);
  });

  test('openExecChannel：复用连接上 exec 已发出后断链不重试，避免重复执行非幂等命令', async () => {
    const harness = await createHarness();
    const target = harness.makeTarget({ hostKeyFingerprint: harness.hostFingerprint });
    harness.state.onExec = ({ command, stream }) => {
      stream.write(`ok:${command}`);
      stream.exit(0);
      stream.end();
    };
    const warm = await runSshRaw(target, { remoteCommand: 'warm', timeoutMs: 2000 });
    expect(warm.stdout).toBe('ok:warm');
    expect(harness.state.connections).toBe(1);

    harness.state.abortExecCommand = 'deploy-wrapper';
    let err = null;
    try {
      await runSshRaw(target, { remoteCommand: 'deploy-wrapper', timeoutMs: 3000 });
    } catch (caught) {
      err = caught;
    }
    expect(err).toBeTruthy();
    expect(err.status).toBe(502);
    // 服务端仅收到一次该命令，断链后客户端未重连重发
    expect(harness.state.execRequests.filter((cmd) => cmd === 'deploy-wrapper').length).toBe(1);
    expect(harness.state.execRequests.length).toBe(2);
    expect(harness.state.execs.some((item) => item.command === 'deploy-wrapper')).toBe(false);
    await waitFor(() => harness.state.activeConnections === 0);
    expect(harness.state.connections).toBe(1);
  });
});
