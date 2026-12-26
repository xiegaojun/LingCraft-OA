import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { ApiError } from '../../../lib/api_response.ts';

/** SSH 目标连接信息（secret 为已解密的密码或私钥明文，仅存在于内存与子进程 env / 临时私钥文件） */
export interface SshConnectionTarget {
  host: string;
  sshPort: number;
  username: string;
  authType: 'password' | 'key';
  secret?: string | null;
}

export interface SshRunOptions {
  /** 固定写死的远端 bash 脚本（通过 stdin 传给 `bash -s`），禁止拼接未校验用户输入 */
  script: string;
  /** 仅允许白名单正则校验后的参数（releaseId / taskId / envKey 等），统一经 shq 转义后作为 bash $1/$2 位置参数 */
  args?: string[];
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface SshRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface SshRawOptions {
  /** 固定远端命令字符串；任何动态部分必须由调用方先 shq 或经白名单正则校验 */
  remoteCommand: string;
  stdin?: Buffer | string | Readable;
  stdoutFile?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** 为 true 时非 0 退出码不抛错，返回 { code, stdout, stderr } 供 wrapper 解析 JSON 错误契约 */
  allowNonZero?: boolean;
}

interface PreparedSshClient {
  bin: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  secret: string;
  cleanup: () => Promise<void>;
}

const SAFE_HOST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:-]{0,254}$/;
const SAFE_USER_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/** POSIX shell 单引号转义（对已通过正则的值仍统一走 shq） */
export function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function sanitizeOutput(text: string, secret?: string | null): string {
  let out = text;
  if (secret && secret.length >= 3) {
    out = out.split(secret).join('***');
  }
  return out
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 500);
}

/**
 * 选择 ssh 可执行文件及是否 Windows 原生 OpenSSH：
 * - 优先环境变量 SSH_BIN；nativeWindows 按实际二进制路径判定（System32/OpenSSH 为原生，Git MSYS 路径不算原生），
 *   避免把 MSYS ssh 配成 .cmd askpass 或把原生 OpenSSH 配成 .sh askpass；
 * - Windows 默认显式使用系统原生 OpenSSH（System32\OpenSSH\ssh.exe），避免 PATH 中 'ssh' 解析不确定。
 */
function resolveSshBin(_authType: 'password' | 'key'): { bin: string; nativeWindows: boolean } {
  const systemSsh = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
  if (process.env.SSH_BIN) {
    const bin = process.env.SSH_BIN;
    const nativeWindows =
      process.platform === 'win32' && /(?:system32|syswow64)[/\\]openssh[/\\]ssh(?:\.exe)?$/i.test(bin);
    return { bin, nativeWindows };
  }
  if (process.platform === 'win32' && fs.existsSync(systemSsh)) {
    return { bin: systemSsh, nativeWindows: true };
  }
  return { bin: 'ssh', nativeWindows: false };
}

/** 原生 OpenSSH 在含非 ASCII 字符（如中文用户名）的临时路径下 CreateProcessW 启动 askpass 会失败，Windows 优先用 C:\Windows\Temp */
function resolveSshTempRoot(): string {
  if (process.env.LC_SSH_TEMP_DIR) return process.env.LC_SSH_TEMP_DIR;
  if (process.platform === 'win32') {
    const asciiTemp = 'C:\\Windows\\Temp';
    try {
      fs.accessSync(asciiTemp, fs.constants.W_OK);
      return asciiTemp;
    } catch {
      // 不可写时回退 os.tmpdir()
    }
  }
  return os.tmpdir();
}

async function prepareSshClient(target: SshConnectionTarget, remoteCommand: string): Promise<PreparedSshClient> {
  if (!SAFE_HOST_PATTERN.test(target.host) || !SAFE_USER_PATTERN.test(target.username)) {
    throw new ApiError(400, 'SSH 目标主机或账号格式不合法');
  }
  if (!Number.isInteger(target.sshPort) || target.sshPort < 1 || target.sshPort > 65535) {
    throw new ApiError(400, 'SSH 端口不合法');
  }

  const { bin, nativeWindows } = resolveSshBin(target.authType);
  const tmpDir = await fs.promises.mkdtemp(path.join(resolveSshTempRoot(), 'lc-ssh-'));
  const secret = target.secret ?? '';

  const args: string[] = [
    '-o',
    target.authType === 'password' ? 'BatchMode=no' : 'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-p',
    String(target.sshPort),
  ];
  const env: NodeJS.ProcessEnv = { ...process.env };

  try {
    if (target.authType === 'password') {
      const jsPath = path.join(tmpDir, 'askpass.js');
      await fs.promises.writeFile(jsPath, "process.stdout.write((process.env.LC_SSH_PASS || '') + '\\n');\n", {
        mode: 0o600,
      });
      let askpassPath: string;
      if (nativeWindows) {
        askpassPath = path.join(tmpDir, 'askpass.cmd');
        const quotedNode = `"${process.execPath}"`;
        const quotedJs = `"%~dp0askpass.js"`;
        await fs.promises.writeFile(askpassPath, `@echo off\r\n${quotedNode} ${quotedJs} %*\r\n`, { mode: 0o600 });
      } else {
        askpassPath = path.join(tmpDir, 'askpass.sh');
        await fs.promises.writeFile(askpassPath, '#!/usr/bin/env bash\nprintf \'%s\\n\' "$LC_SSH_PASS"\n', {
          mode: 0o700,
        });
      }
      args.push('-o', 'NumberOfPasswordPrompts=1');
      env.SSH_ASKPASS = askpassPath;
      env.SSH_ASKPASS_REQUIRE = 'force';
      env.LC_SSH_PASS = secret;
      if (!env.DISPLAY) {
        env.DISPLAY = 'lingcraft-local:0';
      }
    } else if (secret.trim()) {
      const keyPath = path.join(tmpDir, 'id_deploy_key');
      await fs.promises.writeFile(keyPath, secret, { mode: 0o600 });
      if (nativeWindows) {
        try {
          execFileSync('icacls', [keyPath, '/inheritance:r', '/grant:r', `${os.userInfo().username}:(F)`], {
            stdio: 'ignore',
            windowsHide: true,
          });
        } catch {
          // ACL 收紧失败时由原生 ssh 的权限检查给出明确报错
        }
      }
      args.push('-i', keyPath);
    }

    args.push(`${target.username}@${target.host}`, remoteCommand);
    return {
      bin,
      args,
      env,
      secret,
      cleanup: async () => {
        await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
      },
    };
  } catch (err) {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
}

function spawnSshClient(client: PreparedSshClient): ChildProcessWithoutNullStreams {
  return spawn(client.bin, client.args, {
    shell: false,
    env: client.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

/**
 * 纯 Node child_process.spawn(shell:false) 执行本机 OpenSSH `ssh`：
 * 密码经临时 SSH_ASKPASS + 子进程 env 传递；密钥写临时 0600 文件；用完清理；非 0 退出抛 ApiError(502)。
 */
export async function runSsh(target: SshConnectionTarget, options: SshRunOptions): Promise<SshRunResult> {
  const remoteCommand =
    options.args && options.args.length > 0 ? `bash -s -- ${options.args.map((arg) => shq(arg)).join(' ')}` : 'bash -s';
  const client = await prepareSshClient(target, remoteCommand);
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxOutputBytes = options.maxOutputBytes ?? 1024 * 1024;

  try {
    return await new Promise<SshRunResult>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      const child = spawnSshClient(client);
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        if (stdoutBytes < maxOutputBytes) {
          stdoutChunks.push(chunk.subarray(0, maxOutputBytes - stdoutBytes));
          stdoutBytes += chunk.length;
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBytes < maxOutputBytes) {
          stderrChunks.push(chunk.subarray(0, maxOutputBytes - stderrBytes));
          stderrBytes += chunk.length;
        }
      });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new ApiError(502, `SSH 客户端启动失败：${sanitizeOutput(err.message, client.secret)}`));
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');
        if (timedOut) {
          reject(new ApiError(502, `SSH 连接或执行超时（${Math.round(timeoutMs / 1000)}s）`));
          return;
        }
        if (code !== 0) {
          const detail = sanitizeOutput(stderr || stdout, client.secret);
          reject(new ApiError(502, `SSH 执行失败（退出码 ${code ?? -1}）${detail ? `：${detail}` : ''}`));
          return;
        }
        resolve({ code: code ?? 0, stdout, stderr });
      });

      child.stdin.on('error', () => {
        // 子进程提前退出时忽略 EPIPE
      });
      child.stdin.write(options.script);
      child.stdin.end();
    });
  } finally {
    await client.cleanup();
  }
}

/**
 * 执行固定远端命令并支持独立 stdin（Buffer/string/ReadStream）或 stdout 落临时文件。
 * 仅内部使用：remoteCommand 的固定部分由代码写死，动态路径/参数必须用 shq 或白名单值。
 */
export async function runSshRaw(target: SshConnectionTarget, options: SshRawOptions): Promise<SshRunResult> {
  const client = await prepareSshClient(target, options.remoteCommand);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxOutputBytes = options.maxOutputBytes ?? 4 * 1024 * 1024;

  try {
    return await new Promise<SshRunResult>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      const child = spawnSshClient(client);
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let fileStream: fs.WriteStream | null = null;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fileStream?.destroy();
        reject(err);
      };

      if (options.stdoutFile) {
        fs.mkdirSync(path.dirname(options.stdoutFile), { recursive: true });
        fileStream = fs.createWriteStream(options.stdoutFile);
        fileStream.on('error', (err) => {
          child.kill('SIGKILL');
          fail(err);
        });
        child.stdout.pipe(fileStream);
      } else {
        child.stdout.on('data', (chunk: Buffer) => {
          if (stdoutBytes < maxOutputBytes) {
            stdoutChunks.push(chunk.subarray(0, maxOutputBytes - stdoutBytes));
            stdoutBytes += chunk.length;
          }
        });
      }
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBytes < maxOutputBytes) {
          stderrChunks.push(chunk.subarray(0, maxOutputBytes - stderrBytes));
          stderrBytes += chunk.length;
        }
      });
      child.on('error', (err) => {
        fail(new ApiError(502, `SSH 客户端启动失败：${sanitizeOutput(err.message, client.secret)}`));
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const finish = () => {
          if (timedOut) {
            reject(new ApiError(502, `SSH 连接或执行超时（${Math.round(timeoutMs / 1000)}s）`));
            return;
          }
          const stdout = Buffer.concat(stdoutChunks).toString('utf8');
          const stderr = Buffer.concat(stderrChunks).toString('utf8');
          if (code !== 0 && !options.allowNonZero) {
            const detail = sanitizeOutput(stderr || stdout, client.secret);
            reject(new ApiError(502, `SSH 执行失败（退出码 ${code ?? -1}）${detail ? `：${detail}` : ''}`));
            return;
          }
          resolve({ code: code ?? 0, stdout, stderr });
        };
        if (fileStream) fileStream.end(finish);
        else finish();
      });

      child.stdin.on('error', () => {
        // 对端提前关闭 stdin（例如校验失败）时忽略 EPIPE
      });
      if (options.stdin !== undefined && options.stdin !== null) {
        if (typeof options.stdin === 'string' || Buffer.isBuffer(options.stdin)) {
          child.stdin.end(options.stdin);
        } else {
          options.stdin.on('error', (err) => {
            child.kill('SIGKILL');
            fail(err);
          });
          options.stdin.pipe(child.stdin);
        }
      } else {
        child.stdin.end();
      }
    });
  } finally {
    await client.cleanup();
  }
}

/**
 * 在远端运行固定 Node 脚本（可选 args 与 stdin JSON 数据）。
 * 脚本内容只通过 SSH 原始 stdin/临时文件传输，绝不放进 argv，避免 Windows/MSYS 命令行解析吃掉正则反斜杠；
 * 通过 prelude 注入 process.argv[1..] 保持调用方原有的 argv 下标约定。
 */
export async function runSshNode(
  target: SshConnectionTarget,
  options: {
    script: string;
    args?: string[];
    input?: string | Buffer;
    timeoutMs?: number;
    /** 大输出（如只读 dump 流）直接落盘，不进入 stdout 内存缓冲 */
    stdoutFile?: string;
  },
): Promise<SshRunResult> {
  const argsJson = JSON.stringify(options.args ?? []).replace(/</g, '\\u003c');
  const body = `process.argv.splice(1, 0, ...${argsJson});\n${options.script}`;
  const timeoutMs = options.timeoutMs ?? 30_000;

  if (options.input === undefined || options.input === null || options.input === '') {
    return runSshRaw(target, {
      remoteCommand: 'node --input-type=commonjs',
      stdin: body,
      timeoutMs,
      stdoutFile: options.stdoutFile,
    });
  }

  const rand = crypto.randomBytes(12).toString('hex');
  const remoteTmp = `/tmp/.lc-node-${rand}.cjs`;
  await runSshRaw(target, {
    remoteCommand: `cat > ${shq(remoteTmp)} && chmod 600 ${shq(remoteTmp)}`,
    stdin: body,
    timeoutMs: 30_000,
  });
  try {
    return await runSshRaw(target, {
      remoteCommand: `node ${shq(remoteTmp)}`,
      stdin: options.input,
      timeoutMs,
      stdoutFile: options.stdoutFile,
    });
  } finally {
    await runSshRaw(target, {
      remoteCommand: `rm -f -- ${shq(remoteTmp)}`,
      timeoutMs: 15_000,
    }).catch(() => undefined);
  }
}

/** 打开远端命令 stdout 流（用于备份经 SSH `cat` 流式下载）；done 在流结束后清理临时凭据 */
export async function openSshStream(
  target: SshConnectionTarget,
  remoteCommand: string,
): Promise<{ stream: NodeJS.ReadableStream; done: Promise<void> }> {
  const client = await prepareSshClient(target, remoteCommand);
  const child = spawnSshClient(client);
  child.stderr.resume();
  child.stdin.end();
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', (err) => {
      reject(new ApiError(502, `SSH 下载失败：${sanitizeOutput(err.message, client.secret)}`));
    });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new ApiError(502, `SSH 下载中断（退出码 ${code ?? -1}）`));
    });
  });
  void done
    .catch(() => undefined)
    .finally(() => {
      void client.cleanup();
    });
  child.stdout.on('error', () => child.kill('SIGKILL'));
  return { stream: child.stdout, done };
}
