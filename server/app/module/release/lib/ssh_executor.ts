import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

const SAFE_HOST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.:-]{0,254}$/;
const SAFE_USER_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/** POSIX shell 单引号转义（对已通过正则的值仍统一走 shq） */
export function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function sanitizeOutput(text: string, secret?: string | null): string {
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
 * 选择 ssh 可执行文件：
 * - 优先环境变量 SSH_BIN；
 * - Windows 密码认证优先系统原生 OpenSSH（C:\Windows\System32\OpenSSH\ssh.exe，原生支持 .cmd SSH_ASKPASS）；
 * - 其余回退 PATH 中的 ssh（开发 Windows Git Bash 环境下 Git ssh 也支持 POSIX .sh askpass）。
 */
function resolveSshBin(authType: 'password' | 'key'): { bin: string; nativeWindows: boolean } {
  if (process.env.SSH_BIN) {
    return { bin: process.env.SSH_BIN, nativeWindows: process.platform === 'win32' };
  }
  const systemSsh = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
  if (process.platform === 'win32' && authType === 'password' && fs.existsSync(systemSsh)) {
    return { bin: systemSsh, nativeWindows: true };
  }
  return { bin: 'ssh', nativeWindows: false };
}

/**
 * 纯 Node child_process.spawn(shell:false) 执行本机 OpenSSH `ssh`：
 * - 防注入：host/username 二次白名单正则校验且首字符非 `-`、端口强制整数，目标以 user@host 位置参数置于选项之后；
 * - 密码认证：临时 askpass 脚本仅输出子进程 env `LC_SSH_PASS`（跨平台 Node 读 env 无 cmd `%`/`&` 展开问题）：
 *   原生 Windows OpenSSH 配 `askpass.cmd` + `askpass.js`，Git Bash/POSIX 配 `askpass.sh`；
 *   密码模式用 `BatchMode=no` + `NumberOfPasswordPrompts=1` + `SSH_ASKPASS_REQUIRE=force`（BatchMode=yes 会禁用 askpass）；
 * - 密钥认证：私钥写入临时文件（0600）经 `-i` 传入 + `BatchMode=yes`；
 * - 临时目录用完在 finally 强制清理；非 0 退出抛 ApiError(502) 且 stderr 先脱敏。
 */
export async function runSsh(target: SshConnectionTarget, options: SshRunOptions): Promise<SshRunResult> {
  if (!SAFE_HOST_PATTERN.test(target.host) || !SAFE_USER_PATTERN.test(target.username)) {
    throw new ApiError(400, 'SSH 目标主机或账号格式不合法');
  }
  if (!Number.isInteger(target.sshPort) || target.sshPort < 1 || target.sshPort > 65535) {
    throw new ApiError(400, 'SSH 端口不合法');
  }

  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxOutputBytes = options.maxOutputBytes ?? 1024 * 1024;
  const { bin, nativeWindows } = resolveSshBin(target.authType);
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'lc-ssh-'));
  const secret = target.secret ?? '';

  try {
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
      args.push('-i', keyPath);
    }

    const remoteCommand =
      options.args && options.args.length > 0
        ? `bash -s -- ${options.args.map((arg) => shq(arg)).join(' ')}`
        : 'bash -s';
    args.push(`${target.username}@${target.host}`, remoteCommand);

    return await new Promise<SshRunResult>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      const child = spawn(bin, args, {
        shell: false,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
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
        reject(new ApiError(502, `SSH 客户端启动失败：${sanitizeOutput(err.message, secret)}`));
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
          const detail = sanitizeOutput(stderr || stdout, secret);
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
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
