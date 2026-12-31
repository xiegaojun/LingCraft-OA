// dev 启动前清理上一次残留的 node 进程：Windows 下 Ctrl+C 经常杀不掉
// vite / egg-bin 的 detached 子进程树，导致下次 pnpm dev 端口冲突直接 exit 1。
// 只杀「监听 dev 端口且进程名为 node」的进程，避免误伤无关程序。
import { spawnSync } from 'node:child_process';

const PORTS = [7001, 5173];
const isWin = process.platform === 'win32';

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return r.status === 0 ? (r.stdout ?? '') : '';
}

function pidsOnPort(port) {
  if (isWin) {
    const pids = new Set();
    for (const line of run('netstat', ['-ano', '-p', 'TCP']).split('\n')) {
      const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
      if (m && Number(m[1]) === port) pids.add(m[2]);
    }
    return [...pids];
  }
  const out = run('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN']);
  return out.split('\n').filter(Boolean);
}

function isNodeProcess(pid) {
  if (isWin) {
    return /"node(\.exe)?"/i.test(run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']));
  }
  return /node/.test(run('ps', ['-p', String(pid), '-o', 'comm=']));
}

function killTree(pid) {
  if (isWin) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);
  else spawnSync('kill', ['-9', String(pid)]);
}

if (!isWin && spawnSync('lsof', ['-v'], { stdio: 'ignore' }).error) {
  console.warn('[kill-dev-ports] 未找到 lsof，跳过 dev 端口清理');
  process.exit(0);
}

const killed = [];
for (const port of PORTS) {
  for (const pid of pidsOnPort(port)) {
    if (Number(pid) === process.pid || !isNodeProcess(pid)) continue;
    killTree(pid);
    killed.push(`:${port} -> pid ${pid}`);
  }
}
if (killed.length) console.log(`[kill-dev-ports] 已清理残留进程: ${killed.join(', ')}`);
