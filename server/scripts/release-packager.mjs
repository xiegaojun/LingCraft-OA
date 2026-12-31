/**
 * LingCraft-OA 自包含发布包构建器（纯 ESM，仅在开发机源仓库运行，绝不拷入生产包）。
 *
 * 注意：本模块依赖根 devDependency `tar`（动态惰性加载），调用方必须在开发机源仓库内运行，
 * 使用动态 file URL import（不要在生产后端静态 import 本文件）。
 *
 * 用法：
 *   import { buildRelease } from './release-packager.mjs';
 *   const result = await buildRelease({ projectRoot, build: true, remark: '...' });
 *   // 使用完成后：await result.cleanup() 清理 workDir（开发机不留归档库）
 */
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

async function makeTarball(tarballPath, cwd, entries) {
  const { create: tarCreate } = await import('tar');
  await tarCreate({ gzip: true, file: tarballPath, cwd, portable: true, noPax: true }, entries);
}

const RELEASE_ID_RE = /^[A-Za-z0-9._-]{8,80}$/;
const VERSION_MAX_LENGTH = 50;
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const FORBIDDEN_NODE_MODULES = ['vitest', 'typescript', '@eggjs/bin', 'egg-bin', '@eggjs/mock', 'vue', 'vite'];
const BUILD_STAGE_TOTAL = 6;

/** 向 stdout 输出阶段标记（后端发布任务会实时读取 build.log 并映射为进度与日志） */
function emitStage(step, label) {
  process.stdout.write(`[release-build] [${step}/${BUILD_STAGE_TOTAL}] ${label}\n`);
}

function assertReleaseId(releaseId) {
  if (typeof releaseId !== 'string' || !RELEASE_ID_RE.test(releaseId) || releaseId.includes('..')) {
    throw new Error(`非法 releaseId: ${releaseId}（须匹配 ^[A-Za-z0-9._-]{8,80}$ 且不含 ..）`);
  }
  return releaseId;
}

/** 校验并规范发布版本号：x.y.z，可带 -beta.1 类后缀，最长 50 字符 */
function normalizeReleaseVersion(value, label = '版本号') {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || trimmed.length > VERSION_MAX_LENGTH || !VERSION_RE.test(trimmed)) {
    throw new Error(`${label}格式不正确：需为 x.y.z（可带 -beta.1 类后缀），最长 ${VERSION_MAX_LENGTH} 字符`);
  }
  return trimmed;
}

/**
 * 读取并校验根 package.json 的 version（版本号唯一来源，ADR-0027）：
 * 未传版本号时根 package.json 缺失/空 version 明确拒绝（错误口径与服务端 release_version.ts 一致）。
 */
function resolveRootPackageVersion(projectRoot) {
  let rootPkg = null;
  try {
    rootPkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  } catch {
    // 缺失或非法 JSON 视为无根 package.json，由下方统一抛明确错误
  }
  const rawVersion = rootPkg && typeof rootPkg === 'object' ? rootPkg.version : undefined;
  const trimmed = typeof rawVersion === 'string' ? rawVersion.trim() : '';
  if (!trimmed) {
    throw new Error('未传入版本号，且无法读取项目根 package.json 的 version');
  }
  try {
    return normalizeReleaseVersion(trimmed);
  } catch {
    throw new Error(
      `项目根 package.json 的 version 格式不正确：需为 x.y.z（可带 -beta.1 类后缀），最长 ${VERSION_MAX_LENGTH} 字符`,
    );
  }
}

function runProcess(cmd, args, { cwd, env = process.env, capture = false, timeoutMs = 900_000 }) {
  const result =
    process.platform === 'win32'
      ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', [cmd, ...args].join(' ')], {
          cwd,
          env,
          encoding: 'utf8',
          maxBuffer: 128 * 1024 * 1024,
          stdio: capture ? 'pipe' : 'inherit',
          timeout: timeoutMs,
        })
      : spawnSync(cmd, args, {
          cwd,
          env,
          encoding: 'utf8',
          maxBuffer: 128 * 1024 * 1024,
          stdio: capture ? 'pipe' : 'inherit',
          timeout: timeoutMs,
        });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const stderrTail = typeof result.stderr === 'string' ? result.stderr.slice(-2000) : '';
    throw new Error(`命令失败 (${result.status}): ${cmd} ${args.join(' ')}\n${stderrTail}`);
  }
  return capture ? String(result.stdout || '') : '';
}

function readGitInfo(projectRoot) {
  const runGit = (args) => {
    try {
      return runProcess('git', args, { cwd: projectRoot, capture: true, timeoutMs: 30_000 }).trim();
    } catch {
      return '';
    }
  };
  const gitSha = runGit(['rev-parse', '--short', 'HEAD']) || 'unknown';
  const gitBranch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']) || 'unknown';
  const statusOut = runGit(['status', '--porcelain']);
  return { gitSha, gitBranch, dirty: Boolean(statusOut) };
}

function formatDefaultReleaseId(now, gitSha) {
  const iso = now.toISOString();
  const day = iso.slice(0, 10).replace(/-/g, '');
  const time = iso.slice(11, 19).replace(/:/g, '');
  const suffix = /^[a-f0-9]{4,40}$/i.test(gitSha) ? gitSha : 'release';
  return `${day}-${time}-${suffix}`;
}

function copyNonTsAssets(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return;
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyNonTsAssets(src, dest);
    } else if (entry.isFile() && !entry.name.endsWith('.ts')) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    }
  }
}

function collectServerProdPackageNames(projectRoot, runCommand = runProcess) {
  const raw = runCommand('pnpm', ['--filter', '@lingcraft/server', 'list', '--prod', '--json', '--depth', 'Infinity'], {
    cwd: projectRoot,
    capture: true,
    timeoutMs: 120_000,
  });
  const data = JSON.parse(raw);
  const names = new Set();
  const visitDeps = (deps) => {
    if (!deps || typeof deps !== 'object') return;
    for (const [name, info] of Object.entries(deps)) {
      if (!info || typeof info !== 'object') continue;
      names.add(name);
      visitDeps(info.dependencies);
      visitDeps(info.optionalDependencies);
    }
  };
  for (const root of Array.isArray(data) ? data : []) {
    for (const field of ['dependencies', 'optionalDependencies']) {
      const group = root[field];
      if (!group) continue;
      for (const [name, info] of Object.entries(group)) {
        names.add(name);
        if (info && typeof info === 'object') {
          visitDeps(info.dependencies);
          visitDeps(info.optionalDependencies);
        }
      }
    }
  }
  if (names.size < 50) {
    throw new Error(`pnpm list 返回的生产依赖数量异常: ${names.size}`);
  }
  return names;
}

function pruneStageNodeModules(stageNmDir, prodNames) {
  for (const entry of fs.readdirSync(stageNmDir)) {
    const full = path.join(stageNmDir, entry);
    if (entry.startsWith('.')) {
      removePathSync(full);
      continue;
    }
    if (entry.startsWith('@')) {
      for (const sub of fs.readdirSync(full)) {
        if (!prodNames.has(`${entry}/${sub}`)) {
          removePathSync(path.join(full, sub));
        }
      }
      if (fs.readdirSync(full).length === 0) removePathSync(full);
    } else if (!prodNames.has(entry)) {
      removePathSync(full);
    }
  }
}

function verifyServerPackage(pkgServerDir) {
  const nmDir = path.join(pkgServerDir, 'node_modules');
  let symlinks = 0;
  let nodeBinaries = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) {
        symlinks += 1;
      } else if (entry.isDirectory()) {
        walk(p);
      } else if (entry.name.endsWith('.node')) {
        nodeBinaries += 1;
      }
    }
  };
  walk(nmDir);
  if (symlinks > 0) throw new Error(`包内 node_modules 存在 ${symlinks} 个符号链接`);
  if (nodeBinaries > 0) throw new Error(`包内 node_modules 存在 ${nodeBinaries} 个原生 .node 文件（预期纯 JS）`);

  for (const bad of FORBIDDEN_NODE_MODULES) {
    if (fs.existsSync(path.join(nmDir, bad))) {
      throw new Error(`包内 node_modules 含开发依赖或非生产包: ${bad}`);
    }
  }
  const leoricDriver = path.join(nmDir, 'leoric', 'lib', 'drivers', 'mysql', 'index.js');
  if (!fs.existsSync(leoricDriver) || !fs.readFileSync(leoricDriver, 'utf8').includes('allowPublicKeyRetrieval')) {
    throw new Error('包内 leoric 未应用 allowPublicKeyRetrieval 补丁');
  }

  let modulePkgCount = 0;
  const moduleRoot = path.join(pkgServerDir, 'app', 'module');
  for (const entry of fs.readdirSync(moduleRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && fs.existsSync(path.join(moduleRoot, entry.name, 'package.json'))) {
      modulePkgCount += 1;
    }
  }
  if (modulePkgCount < 15) {
    throw new Error(`tegg 模块 package.json 数量不足: ${modulePkgCount}（预期 >=15）`);
  }
  if (fs.existsSync(path.join(pkgServerDir, 'scripts', 'release-packager.mjs'))) {
    throw new Error('生产包内禁止包含仅开发机使用的 release-packager.mjs');
  }

  for (const sub of ['app', 'config']) {
    const checkTs = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) checkTs(p);
        else if (entry.name.endsWith('.ts')) throw new Error(`发布包含 TS 源码: ${p}`);
      }
    };
    checkTs(path.join(pkgServerDir, sub));
  }
}

async function computeDirectoryContentMeta(pkgDir) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(pkgDir, full).split(path.sep).join('/');
      if (rel === 'release-meta.json') continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push({ full, rel });
    }
  };
  walk(pkgDir);
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;
  for (const item of files) {
    const fileHash = crypto.createHash('sha256').update(fs.readFileSync(item.full)).digest('hex');
    hash.update(`${item.rel}\t${fileHash}\n`);
    sizeBytes += fs.statSync(item.full).size;
  }
  return { sha256: hash.digest('hex'), sizeBytes };
}

async function hashFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** 同步递归删除（不跟随软链接/junction），规避部分 Windows + Node 24 环境 fs.rmSync 静默不删的问题 */
export function removePathSync(target) {
  let st;
  try {
    st = fs.lstatSync(target);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw err;
  }
  if (st.isDirectory() && !st.isSymbolicLink()) {
    for (const entry of fs.readdirSync(target)) removePathSync(path.join(target, entry));
    fs.rmdirSync(target);
  } else {
    try {
      fs.unlinkSync(target);
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'EISDIR') {
        try {
          fs.chmodSync(target, 0o666);
          fs.unlinkSync(target);
        } catch {
          fs.rmdirSync(target);
        }
      } else throw err;
    }
  }
}

const BUILD_META_FILENAME = '.build-meta.json';

/** 计算后端 TS 源码（app.ts、app/**、config/**、tsconfig*.json）内容摘要，用于识别构建后源码变动 */
export function computeServerSourceDigest(projectRoot) {
  const hash = crypto.createHash('sha256');
  const files = [];
  const walkTs = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkTs(full);
      else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full);
    }
  };
  const appTs = path.join(projectRoot, 'server', 'app.ts');
  if (fs.existsSync(appTs)) files.push(appTs);
  walkTs(path.join(projectRoot, 'server', 'app'));
  walkTs(path.join(projectRoot, 'server', 'config'));
  const serverDir = path.join(projectRoot, 'server');
  if (fs.existsSync(serverDir)) {
    for (const name of fs.readdirSync(serverDir)) {
      if (/^tsconfig.*\.json$/.test(name)) files.push(path.join(serverDir, name));
    }
  }
  files.sort();
  for (const file of files) {
    const rel = path.relative(projectRoot, file).replace(/\\/g, '/');
    hash.update(rel);
    hash.update('\0');
    hash.update(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
    hash.update('\n');
  }
  return hash.digest('hex');
}

/** 校验 server/dist 完整且与当前后端源码一致（拒绝 --skip-build 复用构建后已改动的旧产物） */
export function assertServerBuildFresh(projectRoot) {
  const serverDistDir = path.join(projectRoot, 'server', 'dist');
  if (!fs.existsSync(path.join(serverDistDir, 'app.js'))) {
    throw new Error(`后端编译产物不存在: ${path.join(serverDistDir, 'app.js')}`);
  }
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(path.join(serverDistDir, BUILD_META_FILENAME), 'utf8'));
  } catch {
    meta = null;
  }
  if (!meta || meta.sourceDigest !== computeServerSourceDigest(projectRoot)) {
    throw new Error(
      `--skip-build 后端产物与当前源码不一致（缺少 ${BUILD_META_FILENAME} 或构建后修改过 server 源码），请去掉 --skip-build 重新构建`,
    );
  }
  return meta;
}

/**
 * 构建自包含发布包。
 *
 * @param {object} options
 * @param {string} [options.projectRoot] 仓库根目录（默认本文件上三级目录）
 * @param {string} [options.workDir] 中间工作目录（默认 <projectRoot>/node_modules/.cache/lc-release-*）
 * @param {string} [options.releaseId] 版本标识（默认 YYYYMMDD-HHmmss-<gitShortSha>）
 * @param {string} [options.remark] 发布备注
 * @param {string} [options.version] 发布版本号（写入 release-meta.json 与 web/version.json；缺省回退根 package.json 的 version）
 * @param {boolean} [options.build=true] 是否执行 pnpm typecheck + 干净 pnpm build（false 复用已核验源码摘要的 web/dist 与 server/dist）
 * @param {string} [options.outDir] 指定后把 <releaseId>.tar.gz 复制到该目录
 * @param {string} [options.createdBy] 触发人（可选元数据）
 * @param {typeof runProcess} [options.runCommand] 命令执行器（仅脚本测试注入假构建用，业务代码不传）
 */
/**
 * 执行（或核验）本次发布的构建产物：干净清空 server/dist → typecheck → build → 写源码摘要戳，
 * 或 --skip-build 时核验既有 server/dist 源码摘要与 releaseId 一致。
 */
export function prepareReleaseBuild({ projectRoot, releaseId: requestedId, build = true, runCommand = runProcess }) {
  const buildTime = new Date().toISOString();
  const { gitSha } = readGitInfo(projectRoot);
  const distVersionPath = path.join(projectRoot, 'web', 'dist', 'version.json');
  const serverDistDir = path.join(projectRoot, 'server', 'dist');
  let releaseId;
  if (build) {
    releaseId = assertReleaseId(requestedId || formatDefaultReleaseId(new Date(buildTime), gitSha));
  } else {
    let distVersion;
    try {
      distVersion = JSON.parse(fs.readFileSync(distVersionPath, 'utf8'));
    } catch {
      throw new Error('--skip-build 缺少 web/dist/version.json，请先执行 pnpm build');
    }
    const embeddedReleaseId = assertReleaseId(distVersion?.releaseId);
    if (requestedId && requestedId !== embeddedReleaseId) {
      throw new Error(
        `--skip-build 产物内嵌 releaseId (${embeddedReleaseId}) 与指定 releaseId (${requestedId}) 不一致，请重新构建`,
      );
    }
    releaseId = embeddedReleaseId;
  }

  if (build) {
    const preSourceDigest = computeServerSourceDigest(projectRoot);
    removePathSync(serverDistDir);
    const buildEnv = { ...process.env, VITE_APP_RELEASE_ID: releaseId };
    emitStage(1, '类型检查（pnpm typecheck）');
    runCommand('pnpm', ['typecheck'], { cwd: projectRoot, env: buildEnv, timeoutMs: 600_000 });
    emitStage(2, '构建前后端产物（pnpm build）');
    runCommand('pnpm', ['build'], { cwd: projectRoot, env: buildEnv, timeoutMs: 900_000 });
    const postSourceDigest = computeServerSourceDigest(projectRoot);
    if (postSourceDigest !== preSourceDigest) {
      throw new Error('构建期间后端源码发生变动，请重新触发打包');
    }
    if (!fs.existsSync(path.join(serverDistDir, 'app.js'))) {
      throw new Error(`后端编译产物不存在: ${path.join(serverDistDir, 'app.js')}`);
    }
    writeJson(path.join(serverDistDir, BUILD_META_FILENAME), {
      releaseId,
      sourceDigest: postSourceDigest,
      builtAt: new Date().toISOString(),
    });
  }
  const distVersion = JSON.parse(fs.readFileSync(distVersionPath, 'utf8'));
  if (distVersion.releaseId !== releaseId) {
    throw new Error(
      `构建产物 version.json releaseId (${distVersion.releaseId}) 与目标 releaseId (${releaseId}) 不一致`,
    );
  }
  assertServerBuildFresh(projectRoot);
  return { releaseId, buildTime, distVersion };
}

export async function buildRelease(options = {}) {
  const scriptRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const projectRoot = path.resolve(options.projectRoot || scriptRepoRoot);
  const build = options.build !== false;
  const requestedVersion =
    options.version !== undefined && options.version !== null ? normalizeReleaseVersion(options.version) : null;
  const remark = typeof options.remark === 'string' ? options.remark : '';
  const runCommand = options.runCommand || runProcess;
  const { gitSha, gitBranch, dirty } = readGitInfo(projectRoot);
  const { releaseId, distVersion } = prepareReleaseBuild({
    projectRoot,
    releaseId: options.releaseId,
    build,
    runCommand: options.runCommand,
  });
  const buildTime = distVersion.buildTime || new Date().toISOString();

  const serverPkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'server', 'package.json'), 'utf8'));
  const version = requestedVersion ?? resolveRootPackageVersion(projectRoot);

  // 默认放在仓库 node_modules/.cache 下（gitignored、与项目同盘、避开 Windows 非 ASCII 用户名下 Temp 的 cpSync EIO 问题）
  const defaultCacheRoot = path.join(projectRoot, 'node_modules', '.cache');
  fs.mkdirSync(defaultCacheRoot, { recursive: true });
  const workDir = path.resolve(
    options.workDir || (await fs.promises.mkdtemp(path.join(defaultCacheRoot, 'lc-release-'))),
  );
  fs.mkdirSync(workDir, { recursive: true });
  const serverDistDir = path.join(projectRoot, 'server', 'dist');

  emitStage(3, '组装发布包目录并读取生产依赖清单');
  const pkgDir = path.join(workDir, 'pkg');
  removePathSync(pkgDir);
  const pkgWebDir = path.join(pkgDir, 'web');
  const pkgServerDir = path.join(pkgDir, 'server');
  fs.mkdirSync(pkgServerDir, { recursive: true });

  // 1. 前端产物 + version.json（以 Vite 插件生成的 dist/version.json 为准，绝不改写仓库 web/dist）
  fs.cpSync(path.join(projectRoot, 'web', 'dist'), pkgWebDir, { recursive: true });
  const versionJson = {
    ...distVersion,
    releaseId: distVersion.releaseId,
    version,
    gitSha: distVersion.gitSha || gitSha,
    dirty,
    buildTime: distVersion.buildTime || buildTime,
    remark,
  };
  writeJson(path.join(pkgWebDir, 'version.json'), versionJson);

  // 2. 后端编译产物 + package.json + start-prod.mjs + 非 TS 资产
  fs.cpSync(serverDistDir, pkgServerDir, { recursive: true });
  removePathSync(path.join(pkgServerDir, BUILD_META_FILENAME));
  const pkgServerPkgJson = {
    name: serverPkg.name,
    version: serverPkg.version,
    private: true,
    description: serverPkg.description,
    type: 'module',
    engines: serverPkg.engines || { node: '>=22.18.0' },
    dependencies: serverPkg.dependencies,
    scripts: { start: 'node scripts/start-prod.mjs' },
  };
  writeJson(path.join(pkgServerDir, 'package.json'), pkgServerPkgJson);
  fs.mkdirSync(path.join(pkgServerDir, 'scripts'), { recursive: true });
  fs.copyFileSync(
    path.join(projectRoot, 'server', 'scripts', 'start-prod.mjs'),
    path.join(pkgServerDir, 'scripts', 'start-prod.mjs'),
  );
  copyNonTsAssets(path.join(projectRoot, 'server', 'app'), path.join(pkgServerDir, 'app'));
  // @eggjs/static 中间件在 app/public 不存在时会尝试运行时 mkdir；预建空目录避免只读版本目录下 EACCES
  fs.mkdirSync(path.join(pkgServerDir, 'app', 'public'), { recursive: true });
  copyNonTsAssets(path.join(projectRoot, 'server', 'config'), path.join(pkgServerDir, 'config'));

  // 3. 随包携带 deploy/ 运维脚本与模板
  const deploySrc = path.join(projectRoot, 'deploy');
  const pkgDeployDir = path.join(pkgDir, 'deploy');
  if (fs.existsSync(deploySrc)) {
    fs.cpSync(deploySrc, pkgDeployDir, { recursive: true });
  }

  // 4. 干净暂存目录安装纯生产依赖（hoisted 扁平真实目录，后按服务端生产闭包剪枝）
  const prodNames = collectServerProdPackageNames(projectRoot, runCommand);
  const stageDir = path.join(workDir, 'stage-install');
  removePathSync(stageDir);
  fs.mkdirSync(path.join(stageDir, 'server'), { recursive: true });
  for (const file of ['package.json', 'pnpm-lock.yaml']) {
    fs.copyFileSync(path.join(projectRoot, file), path.join(stageDir, file));
  }
  fs.cpSync(path.join(projectRoot, 'patches'), path.join(stageDir, 'patches'), { recursive: true });
  fs.copyFileSync(path.join(projectRoot, 'server', 'package.json'), path.join(stageDir, 'server', 'package.json'));
  let workspaceYaml = fs.readFileSync(path.join(projectRoot, 'pnpm-workspace.yaml'), 'utf8');
  workspaceYaml = workspaceYaml.replace(/packages:\n(?: {2}- .*\n)+/, 'packages:\n  - server\n');
  if (!/^nodeLinker:/m.test(workspaceYaml)) workspaceYaml += '\nnodeLinker: hoisted\n';
  fs.writeFileSync(path.join(stageDir, 'pnpm-workspace.yaml'), workspaceYaml, 'utf8');
  fs.writeFileSync(path.join(stageDir, '.npmrc'), 'node-linker=hoisted\nignore-scripts=true\n', 'utf8');

  emitStage(4, '预装纯生产依赖（pnpm install --prod）');
  runCommand('pnpm', ['install', '--prod', '--frozen-lockfile', '--filter', '@lingcraft/server', '--ignore-scripts'], {
    cwd: stageDir,
    timeoutMs: 900_000,
  });
  emitStage(5, '剪枝并校验包内 node_modules');
  const stageNmDir = path.join(stageDir, 'node_modules');
  pruneStageNodeModules(stageNmDir, prodNames);
  fs.cpSync(stageNmDir, path.join(pkgServerDir, 'node_modules'), {
    recursive: true,
    dereference: true,
  });
  verifyServerPackage(pkgServerDir);

  // 5. release-meta.json 与 tar.gz
  emitStage(6, '生成清单元数据并压缩 tar.gz');
  const contentMeta = await computeDirectoryContentMeta(pkgDir);
  const meta = {
    releaseId,
    version,
    gitSha,
    gitBranch,
    dirty,
    buildTime,
    remark,
    sha256: contentMeta.sha256,
    sizeBytes: contentMeta.sizeBytes,
  };
  if (options.createdBy) meta.createdBy = String(options.createdBy);
  writeJson(path.join(pkgDir, 'release-meta.json'), meta);

  const tarEntries = ['web', 'server', 'release-meta.json'];
  if (fs.existsSync(pkgDeployDir)) tarEntries.push('deploy');
  const tarballPath = path.join(workDir, `${releaseId}.tar.gz`);
  await makeTarball(tarballPath, pkgDir, tarEntries);
  const sha256 = await hashFileSha256(tarballPath);
  const sizeBytes = fs.statSync(tarballPath).size;

  if (options.outDir) {
    fs.mkdirSync(options.outDir, { recursive: true });
    fs.copyFileSync(tarballPath, path.join(options.outDir, `${releaseId}.tar.gz`));
  }

  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    removePathSync(workDir);
  };

  return { releaseId, releaseDir: pkgDir, tarballPath, sizeBytes, sha256, meta, workDir, cleanup };
}

async function runCli(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const next = () => {
      const v = argv[i + 1];
      if (v === undefined) throw new Error(`${argv[i]} 缺少参数值`);
      i += 1;
      return v;
    };
    if (argv[i] === '--work-dir') opts.workDir = next();
    else if (argv[i] === '--remark') opts.remark = next();
    else if (argv[i] === '--created-by') opts.createdBy = next();
    else if (argv[i] === '--version') opts.version = next();
    else if (argv[i] === '--project-root') opts.projectRoot = next();
    else throw new Error(`未知参数: ${argv[i]}`);
  }
  if (!opts.workDir) throw new Error('必须指定 --work-dir');
  const result = await buildRelease(opts);
  writeJson(path.join(opts.workDir, 'build-result.json'), {
    releaseId: result.releaseId,
    releaseDir: result.releaseDir,
    tarballPath: result.tarballPath,
    sizeBytes: result.sizeBytes,
    sha256: result.sha256,
    meta: result.meta,
    workDir: result.workDir,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`${err?.stack || err}\n`);
    process.exitCode = 1;
  });
}
