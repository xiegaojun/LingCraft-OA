import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DeployEnvKey } from '../model/SysDeployEnv.ts';

export interface PrecheckItem {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
  level: 'ok' | 'warn' | 'fail';
}

function runCmd(cmd: string, args: string[]): { code: number | null; stdout: string; stderr: string } {
  try {
    const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5000, windowsHide: true });
    return { code: res.status, stdout: String(res.stdout || '').trim(), stderr: String(res.stderr || '').trim() };
  } catch (err) {
    return { code: null, stdout: '', stderr: (err as Error).message };
  }
}

function probeTcp(port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function readEnvFileValue(filePath: string, key: string): string | null {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = text.match(new RegExp(`^${escaped}=(?:"([^"]*)"|'([^']*)'|([^\\r\\n]+))\\s*$`, 'm'));
    return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : null;
  } catch {
    return null;
  }
}

function nearestExistingDir(target: string): string {
  let dir = target;
  while (true) {
    if (fs.existsSync(dir)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return target;
    dir = parent;
  }
}

/** 本机真实预检：Node/MySQL/Nginx/systemd/磁盘/内存/持久上传目录均实测，绝不硬编码 ok */
export async function collectLocalPrecheckItems(opts: {
  envKey: DeployEnvKey;
  releaseBaseDir: string;
  releaseStateRoot: string;
  testMode: boolean;
  minFreeBytes: number;
  defaultStorageDir: string;
  backendPort: number;
}): Promise<PrecheckItem[]> {
  const items: PrecheckItem[] = [];
  const add = (key: string, label: string, ok: boolean, detail: string, level: PrecheckItem['level']) => {
    items.push({ key, label, ok, detail, level });
  };

  const nodeRes = runCmd('node', ['-v']);
  const nodeVer = nodeRes.stdout || process.version;
  const [maj, min] = nodeVer.replace(/^v/, '').split('.').map(Number);
  const nodeOk = maj > 22 || (maj === 22 && min >= 18);
  add('node', 'Node 版本 >=22.18', nodeOk, `当前 ${nodeVer}`, nodeOk ? 'ok' : 'fail');

  const mysqlBin = runCmd('mysql', ['--version']);
  const mysqldBin = runCmd('mysqld', ['--version']);
  const mysqlPort = Number(process.env.MYSQL_PORT || 3306);
  const mysqlPortOk = await probeTcp(mysqlPort);
  const mysqlOk = mysqlBin.code === 0 || mysqldBin.code === 0 || mysqlPortOk;
  const mysqlDetail = [
    mysqlBin.code === 0 ? mysqlBin.stdout.split(/\r?\n/)[0] : 'mysql 客户端未找到',
    `127.0.0.1:${mysqlPort} ${mysqlPortOk ? '可连接' : '不可连接'}`,
  ].join('；');
  add('mysql', 'MySQL 可用性', mysqlOk, mysqlDetail, mysqlOk ? 'ok' : 'fail');

  const nginxRes = runCmd('nginx', ['-v']);
  const nginxVer = (nginxRes.stderr || nginxRes.stdout).split(/\r?\n/)[0] || '';
  const nginxOk = nginxRes.code === 0 && /nginx/i.test(nginxVer);
  add(
    'nginx',
    'Nginx 可执行文件',
    nginxOk,
    nginxOk ? nginxVer : 'nginx -v 未成功执行（未安装或不在 PATH）',
    nginxOk ? 'ok' : opts.testMode ? 'warn' : 'fail',
  );

  for (const [key, label, unit] of [
    ['systemdMysql', 'MySQL systemd 服务', 'mysql.service'],
    ['systemdNginx', 'Nginx systemd 服务', 'nginx.service'],
    ['systemdApp', `后端 lingcraft-${opts.envKey} 服务`, `lingcraft-${opts.envKey}.service`],
  ] as const) {
    if (opts.testMode || process.platform !== 'linux') {
      const detail = opts.testMode ? '测试模式未探测真实 systemd 服务' : '非 Linux 平台未探测真实 systemd 服务';
      add(key, label, false, detail, 'warn');
    } else {
      const res = runCmd('systemctl', ['is-active', unit]);
      const text = res.stdout || (res.code === null ? 'unavailable' : `exit=${res.code}`);
      const ok = text === 'active';
      add(key, label, ok, `systemctl is-active ${unit}: ${text}`, ok ? 'ok' : 'warn');
    }
  }

  const envFileValue = readEnvFileValue(`/etc/lingcraft/${opts.envKey}.env`, 'FILE_STORAGE_DIR');
  const uploadDir =
    envFileValue || process.env.FILE_STORAGE_DIR || opts.defaultStorageDir || `/srv/lingcraft/${opts.envKey}/uploads`;
  const releasesDir = path.join(opts.releaseBaseDir, opts.envKey, 'releases');
  const probeUpload = (): { uploadOk: boolean; uploadDetail: string } => {
    try {
      const isAbs = path.isAbsolute(uploadDir);
      const realUpload = isAbs && fs.existsSync(uploadDir) ? fs.realpathSync(uploadDir) : path.resolve(uploadDir);
      const resolvedReleases = path.resolve(releasesDir);
      const outsideReleases = realUpload !== resolvedReleases && !realUpload.startsWith(resolvedReleases + path.sep);
      if (!isAbs) return { uploadOk: false, uploadDetail: `FILE_STORAGE_DIR 非绝对路径：${uploadDir}` };
      if (!outsideReleases)
        return { uploadOk: false, uploadDetail: `上传目录位于 releases 内部（危险）：${realUpload}` };
      if (!fs.existsSync(uploadDir)) return { uploadOk: false, uploadDetail: `上传目录不存在：${uploadDir}` };
      const probeFile = path.join(uploadDir, `.precheck-probe-${process.pid}-${Date.now()}`);
      fs.writeFileSync(probeFile, 'ok', { encoding: 'utf8', flag: 'wx' });
      fs.unlinkSync(probeFile);
      return { uploadOk: true, uploadDetail: `目录存在、可写且独立于 releases：${realUpload}` };
    } catch (err) {
      return { uploadOk: false, uploadDetail: `上传目录检查失败：${(err as Error).message}` };
    }
  };
  const { uploadOk, uploadDetail } = probeUpload();
  add(
    'persistentUploadOutsideRelease',
    '持久上传目录可写且在版本目录外',
    uploadOk,
    uploadDetail,
    uploadOk ? 'ok' : 'fail',
  );

  const diskFreeBytes = (() => {
    try {
      const st = fs.statfsSync(nearestExistingDir(releasesDir));
      return Number(st.bavail) * Number(st.bsize);
    } catch {
      return null;
    }
  })();
  const diskOk = diskFreeBytes !== null && diskFreeBytes >= opts.minFreeBytes;
  add(
    'disk',
    '磁盘剩余空间 >= 阈值',
    diskOk,
    diskFreeBytes === null
      ? '无法读取磁盘剩余空间'
      : `剩余 ${(diskFreeBytes / 1024 ** 3).toFixed(2)} GiB（要求 >= ${(opts.minFreeBytes / 1024 ** 3).toFixed(2)} GiB）`,
    diskOk ? 'ok' : 'fail',
  );

  const memTotal = os.totalmem();
  const memFree = os.freemem();
  const memWarn = memFree < 300 * 1024 ** 2;
  add(
    'memory',
    '内存容量',
    !memWarn,
    `总内存 ${(memTotal / 1024 ** 3).toFixed(2)} GiB，可用 ${(memFree / 1024 ** 3).toFixed(2)} GiB`,
    memWarn ? 'warn' : 'ok',
  );

  add(
    'backendPort',
    '后端端口配置',
    Number(opts.backendPort) > 0,
    `端口 ${opts.backendPort}`,
    Number(opts.backendPort) > 0 ? 'ok' : 'fail',
  );

  return items;
}

/** 远端只读真实预检 node 脚本（通过 runSshNode argv 传参，无 shell 拼接） */
export const REMOTE_PRECHECK_NODE = `
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { spawnSync } = require("node:child_process");
const [baseDir, envKey, opsDir, portStr, testModeStr, minFreeStr] = process.argv.slice(1);
const testMode = testModeStr === 'true';
const minFreeBytes = Number(minFreeStr) > 0 ? Number(minFreeStr) : 3 * 1024 ** 3;
const items = [];
function add(key, label, ok, detail, level) {
  items.push({ key, label, ok: Boolean(ok), detail: String(detail), level: level || (ok ? "ok" : "fail") });
}
function cmd(cmdName, args) {
  try {
    const r = spawnSync(cmdName, args, { encoding: "utf8", timeout: 5000 });
    return { code: r.status, stdout: String(r.stdout || "").trim(), stderr: String(r.stderr || "").trim() };
  } catch (e) { return { code: null, stdout: "", stderr: String(e && e.message || e) }; }
}
const nodeVer = process.version;
const [maj, min] = nodeVer.slice(1).split(".").map(Number);
add("node", "Node 版本 >=22.18", maj > 22 || (maj === 22 && min >= 18), nodeVer);
const mysqlCli = cmd("mysql", ["--version"]);
const mysqldBin = cmd("mysqld", ["--version"]);
let tcp3306 = false;
try {
  const probe = spawnSync("bash", ["-c", "timeout 2 bash -c '</dev/tcp/127.0.0.1/3306'"], { stdio: "ignore", timeout: 4000 });
  tcp3306 = probe.status === 0;
} catch (_) {}
add("mysql", "MySQL 可用性", mysqlCli.code === 0 || mysqldBin.code === 0 || tcp3306,
  (mysqlCli.code === 0 ? mysqlCli.stdout.split("\\n")[0] : "mysql 客户端未找到") + "；3306 " + (tcp3306 ? "可连接" : "未连通"));
const nginxRes = cmd("nginx", ["-v"]);
const nginxVer = (nginxRes.stderr || nginxRes.stdout).split("\\n")[0] || "";
add("nginx", "Nginx 可执行文件", nginxRes.code === 0 && /nginx/i.test(nginxVer), nginxVer || "未找到 nginx");
for (const unit of ["mysql.service", "nginx.service", "lingcraft-" + envKey + ".service"]) {
  const r = cmd("systemctl", ["is-active", unit]);
  const text = r.stdout || ("exit=" + r.code);
  if (testMode) add("systemd-" + unit, "systemd " + unit, false, "测试模式未探测真实 systemd 服务", "warn");
  else add("systemd-" + unit, "systemd " + unit, text === "active", text, text === "active" ? "ok" : "warn");
}
const wrapper = opsDir + "/local-switch.sh";
const sudoers = fs.existsSync("/etc/sudoers.d/lingcraft-release");
const opsOk = testMode || (fs.existsSync(wrapper) && sudoers);
add("opsScripts", "ops wrapper 与 sudoers 就绪", opsOk, testMode ? "测试模式跳过 ops wrapper/sudoers 强校验" : (wrapper + "=" + fs.existsSync(wrapper) + " sudoers=" + sudoers), testMode ? "warn" : (opsOk ? "ok" : "fail"));
let diskAvail = null;
try { const st = fs.statfsSync(baseDir); diskAvail = Number(st.bavail) * Number(st.bsize); } catch (_) {}
add("disk", "磁盘剩余空间", diskAvail !== null && diskAvail >= minFreeBytes, diskAvail === null ? "无法读取" : (diskAvail / 1024 ** 3).toFixed(2) + " GiB", diskAvail !== null && diskAvail >= minFreeBytes ? "ok" : "fail");
add("memory", "内存状态", os.freemem() >= 300 * 1024 ** 2, "可用 " + (os.freemem() / 1024 ** 3).toFixed(2) + " GiB / 共 " + (os.totalmem() / 1024 ** 3).toFixed(2) + " GiB", os.freemem() >= 300 * 1024 ** 2 ? "ok" : "warn");
let uploadDir = process.env.FILE_STORAGE_DIR || "";
try {
  const text = fs.readFileSync("/etc/lingcraft/" + envKey + ".env", "utf8");
  const m = text.match(/^FILE_STORAGE_DIR=(?:"([^"]*)"|'([^']*)'|([^\\r\\n]+))\\s*$/m);
  if (m) uploadDir = (m[1] || m[2] || m[3] || "").trim();
} catch (_) {}
if (!uploadDir) uploadDir = "/srv/lingcraft/" + envKey + "/uploads";
const releasesReal = path.resolve(baseDir, envKey, "releases");
let uploadOk = false, uploadDetail = "";
try {
  if (!path.isAbsolute(uploadDir)) throw new Error("FILE_STORAGE_DIR 非绝对路径");
  const realUp = fs.realpathSync(uploadDir);
  const st = fs.statSync(realUp);
  if (!st.isDirectory()) throw new Error("不是目录");
  const outside = realUp !== releasesReal && !realUp.startsWith(releasesReal + path.sep);
  if (!outside) throw new Error("上传目录位于 releases 内: " + realUp);
  try { fs.readdirSync(realUp); } catch (e) { throw new Error("部署账号无读取权限（同步拉取 uploads 需要读权限）: " + (e && e.message)); }
  const runtimeUidOut = cmd("id", ["-u", "lingcraft-app"]).stdout;
  const runtimeUid = /^[0-9]+$/.test(runtimeUidOut) ? Number(runtimeUidOut) : null;
  const currentUid = typeof process.getuid === "function" ? process.getuid() : null;
  let writable = false;
  let writeDetail = "";
  if (currentUid !== null && (runtimeUid === null || currentUid === runtimeUid)) {
    const probeFile = path.join(realUp, ".precheck-" + process.pid);
    fs.writeFileSync(probeFile, "ok"); fs.unlinkSync(probeFile);
    writable = true;
    writeDetail = "已实测当前运行账号可写";
  } else if (runtimeUid !== null && st.uid === runtimeUid && (st.mode & 0o300) === 0o300) {
    writable = true;
    writeDetail = "属主 lingcraft-app 具备写入与进入权限（运行时账号可写）";
  } else {
    writeDetail = "运行时账号不可写（目录属主 uid=" + st.uid + "，运行时账号 uid=" + runtimeUid + "，mode=" + (st.mode & 0o777).toString(8) + "）";
  }
  uploadOk = writable;
  uploadDetail = writable ? realUp + " " + writeDetail + "且在 releases 外" : realUp + " " + writeDetail;
} catch (e) { uploadDetail = uploadDir + " 检查未通过: " + (e && e.message); }
add("persistentUploadOutsideRelease", "持久上传目录可写且在版本目录外", uploadOk, uploadDetail, uploadOk ? "ok" : "fail");
add("backendPort", "后端端口配置", Number(portStr) > 0, "端口 " + portStr);
process.stdout.write(JSON.stringify({ items }));
`;
