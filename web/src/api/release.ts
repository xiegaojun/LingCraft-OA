import { request, requestBlob } from './http';

export type ReleaseEnvKey = 'test' | 'prod';
/** 同步任务落盘命名空间：开发环境为 dev，测试环境为 test */
export type ReleaseTaskEnvKey = ReleaseEnvKey | 'dev';
export type ReleaseRuntimeEnv = 'development' | 'test' | 'production';
export type ReleaseSslMode = 'certbot' | 'manual';

export interface CertMeta {
  subject?: string;
  issuer?: string;
  validFrom?: string;
  validTo?: string;
  expireAt?: string;
  daysLeft?: number;
  fingerprint256?: string;
  fingerprint?: string;
  serialNumber?: string;
  updatedAt?: string;
  mode?: string;
}

export interface ReleaseEnvSummary {
  envKey: ReleaseEnvKey;
  serverId: number | null;
  domain: string;
  backendPort: number;
  sslMode: ReleaseSslMode;
  certMeta: CertMeta | null;
  maintenanceMode: boolean;
  updatedAt: string | null;
}

export interface ReleaseContext {
  runtimeEnv: ReleaseRuntimeEnv;
  currentEnvKey: ReleaseEnvKey | null;
  /** 发布弹窗默认版本号（后端读取项目根 package.json 的 version） */
  defaultVersion: string;
  envs: ReleaseEnvSummary[];
}

/** 当前运行版本信息（GET /api/release/version-info，仅需登录） */
export interface ReleaseVersionInfo {
  version: string;
  releaseId: string;
  buildTime: string | null;
}

export interface ReleaseServerDto {
  id: number;
  name: string;
  host: string;
  sshPort: number;
  username: string;
  authType: 'password' | 'key';
  hasSecret: boolean;
  secretStatus: string;
  hostKeyFingerprint: string | null;
  remark: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReleaseServerPayload {
  name: string;
  host: string;
  sshPort?: number;
  username?: string;
  authType?: 'password' | 'key';
  secret?: string;
  remark?: string;
  clearHostKey?: boolean;
}

export interface ReleaseEnvUpdatePayload {
  serverId?: number | null;
  backendPort?: number;
}

export interface ReleaseVersionItem {
  id: string;
  meta: Record<string, unknown> | null;
  version: Record<string, unknown> | null;
  remark: string | null;
  gitSha: string | null;
  buildTime: string | null;
  sha256: string | null;
  sizeBytes: number;
  exclusiveBytes?: number | null;
  isCurrent: boolean;
  isPrevious: boolean;
  packageDeleted: boolean;
  status: 'running' | 'available' | 'deleted';
  updatedAt: string | null;
}

export interface ReleaseEventItem {
  action?: string;
  actionLabel?: string;
  releaseId?: string | null;
  releaseIds?: string[];
  previousReleaseId?: string | null;
  operator?: string;
  time?: string;
  status?: string;
  note?: string;
  error?: string;
  taskId?: string;
  durationMs?: number;
  domain?: string;
  packageDeleted?: boolean;
  [key: string]: unknown;
}

export interface ReleaseServerStats {
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  diskUsedBytes: number | null;
  memTotalBytes: number;
  memFreeBytes: number;
  memUsedBytes: number;
  loadavg: number[];
  swapTotalBytes?: number | null;
  swapFreeBytes?: number | null;
}

export interface ReleaseBackupItem {
  file: string;
  sizeBytes: number;
  createdAt: string;
  mtime: string;
}

export interface ReleaseOverview {
  envKey: ReleaseEnvKey;
  reachable: boolean;
  message?: string;
  currentReleaseId: string | null;
  previousReleaseId: string | null;
  versions: ReleaseVersionItem[];
  events: ReleaseEventItem[];
  serverStats: ReleaseServerStats | null;
  serviceStatus: string;
  backups: ReleaseBackupItem[];
  domain: string;
  sslMode: ReleaseSslMode;
  backendPort: number;
  certMeta: CertMeta | null;
  dbName?: string | null;
}

export interface ReleaseAggregateItem {
  id: string;
  meta: Record<string, unknown> | null;
  inTest: boolean;
  inProd: boolean;
  currentInTest: boolean;
  currentInProd: boolean;
  packageDeletedOnTest: boolean;
  packageDeletedOnProd: boolean;
}

export interface ReleaseAggregate {
  testReachable: boolean;
  prodReachable: boolean;
  versions: ReleaseAggregateItem[];
}

export interface ReleaseSyncResult {
  manifestFile?: string;
  db?: { file: string; sizeBytes: number; sha256: string; uncompressedBytes?: number };
  uploads?: { file: string; sizeBytes: number; sha256: string; uncompressedBytes?: number };
  sourceObjects?: { triggers: number; views: number; procedures: number; functions: number; events: number };
  definerNotes?: string[];
  import?: Record<string, unknown>;
  maintenanceCleared?: boolean;
  reloginRequired?: boolean;
  restartRequired?: boolean;
  runtimeEnv?: ReleaseRuntimeEnv;
  completionHint?: string;
}

export interface ReleaseTask {
  taskId: string;
  envKey?: ReleaseTaskEnvKey;
  action?: string;
  status?: 'pending' | 'running' | 'success' | 'failed';
  step?: string;
  progress?: number;
  logs?: string[];
  error?: string | null;
  fromReleaseId?: string | null;
  targetReleaseId?: string | null;
  releaseId?: string;
  startedAt?: string;
  updatedAt?: string;
  finishedAt?: string | null;
  syncResult?: ReleaseSyncResult;
  job?: {
    releaseId?: string | null;
    targetReleaseId?: string | null;
    status?: string;
    step?: string;
    progress?: number;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

export interface DnsCheckResult {
  domain: string;
  expectedHost: string | null;
  expectedIps: string[];
  resolvedIps: string[];
  matched: boolean;
  error?: string;
}

export interface PrecheckResult {
  ok: boolean;
  envKey: string;
  items: Array<{ key: string; label: string; ok: boolean; detail: string; level: 'ok' | 'warn' | 'fail' }>;
}

export interface ApplySslResult {
  ok: boolean;
  certMeta: CertMeta;
  domain: string;
  sslMode: ReleaseSslMode;
  dnsCheck: DnsCheckResult | null;
}

export interface SslPrecheckResult {
  dnsCheck: DnsCheckResult;
  certMeta: CertMeta | null;
  items: PrecheckResult['items'];
}

export function fetchReleaseContext(): Promise<ReleaseContext> {
  return request<ReleaseContext>({ url: '/release/context', method: 'GET' });
}

export function fetchReleaseVersionInfo(): Promise<ReleaseVersionInfo> {
  return request<ReleaseVersionInfo>({ url: '/release/version-info', method: 'GET' });
}

export function fetchReleaseServers(): Promise<ReleaseServerDto[]> {
  return request<ReleaseServerDto[]>({ url: '/release/servers', method: 'GET' });
}

export function createReleaseServer(body: ReleaseServerPayload): Promise<ReleaseServerDto> {
  return request<ReleaseServerDto>({ url: '/release/servers', method: 'POST', data: body });
}

export function updateReleaseServer(id: number, body: Partial<ReleaseServerPayload>): Promise<ReleaseServerDto> {
  return request<ReleaseServerDto>({ url: `/release/servers/${id}`, method: 'PUT', data: body });
}

export function deleteReleaseServer(id: number): Promise<null> {
  return request<null>({ url: `/release/servers/${id}`, method: 'DELETE' });
}

export function testReleaseServerSsh(id: number): Promise<{ ok: boolean; message: string; latencyMs?: number }> {
  return request<{ ok: boolean; message: string; latencyMs?: number }>({
    url: `/release/servers/${id}/test-ssh`,
    method: 'POST',
    timeout: 45000,
  });
}

export function updateReleaseEnv(envKey: ReleaseEnvKey, body: ReleaseEnvUpdatePayload): Promise<ReleaseEnvSummary> {
  return request<ReleaseEnvSummary>({ url: `/release/envs/${envKey}`, method: 'PUT', data: body });
}

export function fetchReleaseOverview(envKey: ReleaseEnvKey): Promise<ReleaseOverview> {
  return request<ReleaseOverview>({
    url: '/release/overview',
    method: 'GET',
    params: { env: envKey },
    timeout: 30000,
  });
}

export function fetchReleaseAggregateVersions(): Promise<ReleaseAggregate> {
  return request<ReleaseAggregate>({ url: '/release/aggregate-versions', method: 'GET', timeout: 30000 });
}

export function fetchReleaseTask(taskId: string, envKey: ReleaseTaskEnvKey): Promise<ReleaseTask> {
  return request<ReleaseTask>({
    url: `/release/tasks/${encodeURIComponent(taskId)}`,
    method: 'GET',
    params: { env: envKey },
    timeout: 30000,
  });
}

export function syncReleaseData(body: {
  sourceEnv: ReleaseEnvKey;
}): Promise<{ taskId: string; sourceEnv: ReleaseEnvKey; targetEnv: ReleaseTaskEnvKey }> {
  return request<{ taskId: string; sourceEnv: ReleaseEnvKey; targetEnv: ReleaseTaskEnvKey }>({
    url: '/release/sync',
    method: 'POST',
    data: body,
    timeout: 30000,
  });
}

export function switchReleaseVersion(body: {
  envKey: ReleaseEnvKey;
  releaseId: string;
  confirmNoDbRollback: true;
}): Promise<{ taskId: string }> {
  return request<{ taskId: string }>({ url: '/release/switch', method: 'POST', data: body, timeout: 30000 });
}

export function publishRelease(body: {
  envKey: ReleaseEnvKey;
  remark?: string;
  version?: string;
}): Promise<{ taskId: string }> {
  return request<{ taskId: string }>({ url: '/release/publish', method: 'POST', data: body, timeout: 30000 });
}

export function promoteRelease(body: {
  sourceEnv: ReleaseEnvKey;
  targetEnv: ReleaseEnvKey;
  releaseId: string;
  confirmNoDbRollback: true;
}): Promise<{ taskId: string }> {
  return request<{ taskId: string }>({ url: '/release/promote', method: 'POST', data: body, timeout: 30000 });
}

export function deleteReleaseVersions(body: {
  envKey: ReleaseEnvKey;
  releaseIds: string[];
}): Promise<{ deletedCount: number; envKey: string }> {
  return request<{ deletedCount: number; envKey: string }>({
    url: '/release/versions/delete',
    method: 'POST',
    data: body,
    timeout: 30000,
  });
}

export function applyReleaseSsl(body: {
  envKey: ReleaseEnvKey;
  mode: ReleaseSslMode;
  domain: string;
  certPem?: string;
  keyPem?: string;
}): Promise<ApplySslResult> {
  return request<ApplySslResult>({ url: '/release/ssl/apply', method: 'POST', data: body, timeout: 90000 });
}

export function fetchReleaseDnsCheck(envKey: ReleaseEnvKey): Promise<DnsCheckResult> {
  return request<DnsCheckResult>({
    url: '/release/ssl/dns-check',
    method: 'GET',
    params: { env: envKey },
    timeout: 20000,
  });
}

export function runReleasePrecheck(envKey: ReleaseEnvKey): Promise<PrecheckResult> {
  return request<PrecheckResult>({
    url: '/release/precheck',
    method: 'POST',
    data: { envKey },
    timeout: 60000,
  });
}

export function renewReleaseSsl(body: {
  envKey: ReleaseEnvKey;
  domain?: string;
}): Promise<{ ok: boolean; certMeta: CertMeta }> {
  return request<{ ok: boolean; certMeta: CertMeta }>({
    url: '/release/ssl/renew',
    method: 'POST',
    data: body,
    timeout: 120000,
  });
}

export function fetchReleaseSslPrecheck(envKey: ReleaseEnvKey): Promise<SslPrecheckResult> {
  return request<SslPrecheckResult>({
    url: '/release/ssl/precheck',
    method: 'GET',
    params: { env: envKey },
    timeout: 60000,
  });
}

export function bootstrapReleaseServer(body: {
  envKey: ReleaseEnvKey;
  serverId?: number;
}): Promise<{ taskId: string }> {
  return request<{ taskId: string }>({ url: '/release/bootstrap', method: 'POST', data: body, timeout: 30000 });
}

/** 备份下载必须走带 JWT Authorization 请求头的 blob 请求（window.open 不带请求头会 401） */
export async function downloadReleaseBackup(envKey: ReleaseEnvKey, file: string): Promise<void> {
  const blob = await requestBlob({
    url: '/release/backups/download',
    method: 'GET',
    params: { env: envKey, file },
    timeout: 120000,
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function deleteReleaseBackups(envKey: ReleaseEnvKey, files: string[]): Promise<{ deletedCount: number }> {
  return request<{ deletedCount: number }>({ url: '/release/backups/delete', method: 'POST', data: { envKey, files } });
}

export function restoreReleaseDb(body: {
  envKey: ReleaseEnvKey;
  backupFile: string;
  confirmDomain: string;
}): Promise<{ taskId: string }> {
  return request<{ taskId: string }>({ url: '/release/db/restore', method: 'POST', data: body, timeout: 30000 });
}
