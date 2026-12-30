<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  applyReleaseSsl,
  bootstrapReleaseServer,
  createReleaseServer,
  deleteReleaseBackups,
  downloadReleaseBackup,
  fetchReleaseDnsCheck,
  fetchReleaseSslPrecheck,
  renewReleaseSsl,
  runReleasePrecheck,
  testReleaseServerSsh,
  updateReleaseEnv,
  updateReleaseServer,
  type DnsCheckResult,
  type PrecheckResult,
  type ReleaseEnvKey,
  type ReleaseEnvSummary,
  type ReleaseOverview,
  type ReleaseServerDto,
  type ReleaseSslMode,
} from '@/api/release';
import { ApiError } from '@/api/http';
import { ENV_LABELS, formatBytes, formatDateTime } from '../utils';

const props = defineProps<{
  envKey: ReleaseEnvKey;
  sslOnly: boolean;
  overview: ReleaseOverview | null;
  envSummary: ReleaseEnvSummary | undefined;
  servers: ReleaseServerDto[];
  canManageSsl: boolean;
  canConfigServer: boolean;
  isDev: boolean;
}>();

const emit = defineEmits<{
  switchEnv: [envKey: ReleaseEnvKey];
  refresh: [];
  openRestore: [file: string];
  taskStarted: [payload: { taskId: string; envKey: ReleaseEnvKey; title: string }];
}>();

const certMode = ref<ReleaseSslMode>('manual');
const domain = ref('');
const certPem = ref('');
const keyPem = ref('');
const certFileName = ref('');
const certFileSize = ref(0);
const keyFileName = ref('');
const keyFileSize = ref(0);
const showPemText = ref(false);
const submittingSsl = ref(false);
const sslError = ref('');
const sslSuccess = ref('');
const appliedCertMeta = ref<ReleaseOverview['certMeta']>(null);
const dnsLoading = ref(false);
const dnsResult = ref<DnsCheckResult | null>(null);
const dnsError = ref('');
const renewLoading = ref(false);

let sslPrecheckSeq = 0;
async function loadInitialSslPrecheck(): Promise<void> {
  const seq = ++sslPrecheckSeq;
  const key = props.envKey;
  try {
    const res = await fetchReleaseSslPrecheck(key);
    if (seq !== sslPrecheckSeq || key !== props.envKey) return;
    dnsResult.value = res.dnsCheck;
    if (!appliedCertMeta.value && res.certMeta) appliedCertMeta.value = res.certMeta;
  } catch {
    // 初始证书/DNS 预检获取失败静默降级，不阻塞页面（用户仍可手动触发 DNS 检查）
  }
}

watch(
  () => props.envKey,
  () => {
    certMode.value = props.overview?.sslMode ?? props.envSummary?.sslMode ?? 'manual';
    domain.value = props.overview?.domain ?? props.envSummary?.domain ?? '';
    certPem.value = '';
    keyPem.value = '';
    certFileName.value = '';
    keyFileName.value = '';
    sslError.value = '';
    sslSuccess.value = '';
    appliedCertMeta.value = null;
    dnsResult.value = null;
    dnsError.value = '';
    void loadInitialSslPrecheck();
  },
  { immediate: true },
);

const dnsHasExpectedTarget = computed(() =>
  Boolean(dnsResult.value && (dnsResult.value.expectedHost != null || dnsResult.value.expectedIps.length > 0)),
);
const dnsBannerClass = computed(() => {
  if (!dnsHasExpectedTarget.value) return '';
  return dnsResult.value?.matched ? 'success' : 'warn';
});

const certMeta = computed(
  () => appliedCertMeta.value ?? props.overview?.certMeta ?? props.envSummary?.certMeta ?? null,
);
const shortFingerprint = computed(() => {
  const fp = certMeta.value?.fingerprint256 || certMeta.value?.fingerprint || '';
  if (!fp) return '';
  return fp.length > 18 ? `${fp.slice(0, 11)}…${fp.slice(-7)}` : fp;
});

async function onFileChange(ev: Event, kind: 'cert' | 'key'): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const text = await file.text();
  if (kind === 'cert') {
    certPem.value = text;
    certFileName.value = file.name;
    certFileSize.value = file.size;
  } else {
    keyPem.value = text;
    keyFileName.value = file.name;
    keyFileSize.value = file.size;
  }
}

function switchMode(mode: ReleaseSslMode): void {
  certMode.value = mode;
  sslError.value = '';
  sslSuccess.value = '';
}

async function onApplySsl(): Promise<void> {
  if (submittingSsl.value) return;
  submittingSsl.value = true;
  sslError.value = '';
  sslSuccess.value = '';
  try {
    const result = await applyReleaseSsl({
      envKey: props.envKey,
      mode: certMode.value,
      domain: domain.value.trim(),
      ...(certMode.value === 'manual' ? { certPem: certPem.value, keyPem: keyPem.value } : {}),
    });
    appliedCertMeta.value = result.certMeta;
    sslSuccess.value =
      certMode.value === 'certbot'
        ? 'Certbot 证书已申请/续期并应用成功'
        : '证书与私钥校验通过，HTTPS 配置已应用并更新台账';
    if (result.dnsCheck) dnsResult.value = result.dnsCheck;
    ElMessage.success(sslSuccess.value);
    emit('refresh');
  } catch (err) {
    sslError.value = err instanceof ApiError || err instanceof Error ? err.message : '证书应用失败';
  } finally {
    submittingSsl.value = false;
  }
}

async function onRenewSsl(): Promise<void> {
  if (renewLoading.value || submittingSsl.value) return;
  renewLoading.value = true;
  sslError.value = '';
  sslSuccess.value = '';
  try {
    const trimmedDomain = domain.value.trim();
    const res = await renewReleaseSsl({
      envKey: props.envKey,
      ...(trimmedDomain ? { domain: trimmedDomain } : {}),
    });
    if (res.certMeta) appliedCertMeta.value = res.certMeta;
    sslSuccess.value = '证书续期已执行';
    ElMessage.success('证书续期已执行');
    emit('refresh');
  } catch (err) {
    sslError.value = err instanceof Error ? err.message : '证书续期失败';
  } finally {
    renewLoading.value = false;
  }
}

async function onDnsCheck(): Promise<void> {
  dnsLoading.value = true;
  dnsError.value = '';
  dnsResult.value = null;
  try {
    dnsResult.value = await fetchReleaseDnsCheck(props.envKey);
  } catch (err) {
    dnsError.value = err instanceof Error ? err.message : 'DNS 解析检查失败';
  } finally {
    dnsLoading.value = false;
  }
}

// ---------- 服务器连接配置 ----------
const boundServer = computed(() => {
  const sid = props.envSummary?.serverId;
  if (sid === null || sid === undefined) return null;
  return props.servers.find((s) => s.id === sid) ?? null;
});
const bindServerId = ref<number | null>(null);
const bindingSaving = ref(false);
const bindError = ref('');
const testingSsh = ref(false);
const sshTestResult = ref<{ ok: boolean; text: string } | null>(null);

watch(
  () => [props.envKey, props.envSummary?.serverId] as const,
  () => {
    bindServerId.value = props.envSummary?.serverId ?? null;
    sshTestResult.value = null;
    bindError.value = '';
  },
  { immediate: true },
);

async function saveBinding(): Promise<void> {
  bindingSaving.value = true;
  bindError.value = '';
  try {
    await updateReleaseEnv(props.envKey, { serverId: bindServerId.value });
    ElMessage.success('环境服务器目标绑定已保存');
    emit('refresh');
  } catch (err) {
    bindError.value = err instanceof Error ? err.message : '保存绑定失败';
  } finally {
    bindingSaving.value = false;
  }
}

async function onTestSsh(): Promise<void> {
  if (!boundServer.value || testingSsh.value) return;
  testingSsh.value = true;
  sshTestResult.value = null;
  try {
    const res = await testReleaseServerSsh(boundServer.value.id);
    sshTestResult.value = {
      ok: true,
      text: `${res.message}${res.latencyMs !== undefined ? `（${res.latencyMs} ms）` : ''}`,
    };
    ElMessage.success(res.message);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'SSH 连接失败';
    sshTestResult.value = { ok: false, text: msg };
    ElMessage.error(msg);
  } finally {
    testingSsh.value = false;
  }
}

interface ServerFormState {
  id: number | null;
  name: string;
  host: string;
  sshPort: number;
  username: string;
  authType: 'password' | 'key';
  secret: string;
  remark: string;
  bindAfterCreate: boolean;
  hostKeyFingerprint: string | null;
}

const serverDialogOpen = ref(false);
const serverForm = ref<ServerFormState>({
  id: null,
  name: '',
  host: '',
  sshPort: 22,
  username: 'lingcraft-deploy',
  authType: 'key',
  secret: '',
  remark: '',
  bindAfterCreate: true,
  hostKeyFingerprint: null,
});
const serverSaving = ref(false);
const resettingHostKey = ref(false);
const serverFormError = ref('');
const showServerSecret = ref(false);

function openServerDialog(server: ReleaseServerDto | null): void {
  serverForm.value = server
    ? {
        id: server.id,
        name: server.name,
        host: server.host,
        sshPort: server.sshPort,
        username: server.username,
        authType: server.authType,
        secret: '',
        remark: server.remark || '',
        bindAfterCreate: false,
        hostKeyFingerprint: server.hostKeyFingerprint ?? null,
      }
    : {
        id: null,
        name: '',
        host: '',
        sshPort: 22,
        username: 'lingcraft-deploy',
        authType: 'key',
        secret: '',
        remark: '',
        bindAfterCreate: true,
        hostKeyFingerprint: null,
      };
  serverFormError.value = '';
  showServerSecret.value = false;
  serverDialogOpen.value = true;
}

async function resetHostKey(): Promise<void> {
  const serverId = serverForm.value.id;
  if (serverId === null || resettingHostKey.value) return;
  try {
    await ElMessageBox.confirm(
      '重置后将清除已信任的主机指纹，下次连接会重新学习并信任当前服务器主机密钥。请确认已人工核对服务器身份（如合法重装系统更换主机密钥）。是否继续？',
      '重置主机指纹',
      { type: 'warning', confirmButtonText: '确认重置', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  resettingHostKey.value = true;
  serverFormError.value = '';
  try {
    const updated = await updateReleaseServer(serverId, { clearHostKey: true });
    serverForm.value.hostKeyFingerprint = updated.hostKeyFingerprint ?? null;
    ElMessage.success('主机指纹已重置，下次连接将重新学习');
    emit('refresh');
  } catch (err) {
    serverFormError.value = err instanceof Error ? err.message : '主机指纹重置失败';
  } finally {
    resettingHostKey.value = false;
  }
}

async function saveServerForm(): Promise<void> {
  if (serverSaving.value) return;
  serverFormError.value = '';
  const f = serverForm.value;
  if (!f.name.trim() || !f.host.trim()) {
    serverFormError.value = '请填写服务器名称与主机地址';
    return;
  }
  serverSaving.value = true;
  try {
    const payload = {
      name: f.name.trim(),
      host: f.host.trim(),
      sshPort: Number(f.sshPort) || 22,
      username: f.username.trim(),
      authType: f.authType,
      ...(f.secret ? { secret: f.secret } : {}),
      remark: f.remark,
    };
    const saved = f.id === null ? await createReleaseServer(payload) : await updateReleaseServer(f.id, payload);
    if (f.id === null && f.bindAfterCreate) {
      await updateReleaseEnv(props.envKey, { serverId: saved.id });
    }
    serverDialogOpen.value = false;
    ElMessage.success('服务器配置已保存');
    emit('refresh');
  } catch (err) {
    serverFormError.value = err instanceof Error ? err.message : '服务器保存失败';
  } finally {
    serverSaving.value = false;
  }
}

// ---------- 资源预检 ----------
const precheckLoading = ref(false);
const precheckResult = ref<PrecheckResult | null>(null);
const precheckError = ref('');

watch(
  () => props.envKey,
  () => {
    precheckResult.value = null;
    precheckError.value = '';
  },
);

const canRunPrecheck = computed(() => !props.isDev || props.canConfigServer);

async function onRunPrecheck(): Promise<void> {
  if (!canRunPrecheck.value) return;
  precheckLoading.value = true;
  precheckError.value = '';
  try {
    precheckResult.value = await runReleasePrecheck(props.envKey);
  } catch (err) {
    precheckError.value = err instanceof Error ? err.message : '预检执行失败';
  } finally {
    precheckLoading.value = false;
  }
}

// ---------- 服务器环境初始化 ----------
const bootstrapLoading = ref(false);
const bootstrapError = ref('');

async function onBootstrapServer(): Promise<void> {
  if (bootstrapLoading.value || !props.isDev || !props.canConfigServer) return;
  bootstrapError.value = '';
  const serverId = bindServerId.value ?? props.envSummary?.serverId ?? null;
  if (!serverId) {
    bootstrapError.value = '请先配置目标服务器 SSH 连接并绑定当前环境后再执行初始化';
    ElMessage.warning('请先绑定服务器目标');
    openServerDialog(null);
    return;
  }
  try {
    await ElMessageBox.confirm(
      '将在目标服务器通过 SSH 执行环境初始化脚本（安装/检查 Node 22、MySQL、Nginx 与部署目录权限，耗时可能数分钟）。是否继续？',
      '初始化服务器环境',
      { type: 'warning', confirmButtonText: '继续初始化', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  bootstrapLoading.value = true;
  try {
    const { taskId } = await bootstrapReleaseServer({ envKey: props.envKey, serverId });
    emit('taskStarted', {
      taskId,
      envKey: props.envKey,
      title: `正在初始化${ENV_LABELS[props.envKey]}服务器环境`,
    });
  } catch (err) {
    bootstrapError.value = err instanceof Error ? err.message : '发起服务器初始化失败';
    ElMessage.error(bootstrapError.value);
  } finally {
    bootstrapLoading.value = false;
  }
}

// ---------- 备份 ----------
const downloadingFile = ref('');
const deletingBackupFile = ref('');

async function onDownloadBackup(file: string): Promise<void> {
  if (downloadingFile.value) return;
  downloadingFile.value = file;
  try {
    await downloadReleaseBackup(props.envKey, file);
    ElMessage.success('备份文件已下载');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '备份下载失败');
  } finally {
    downloadingFile.value = '';
  }
}

async function onDeleteBackup(file: string): Promise<void> {
  try {
    await ElMessageBox.confirm(`确认从服务器物理删除备份文件 ${file}？此操作不可恢复。`, '删除数据库备份', {
      type: 'warning',
      confirmButtonText: '确认删除',
      cancelButtonText: '取消',
    });
  } catch {
    return;
  }
  deletingBackupFile.value = file;
  try {
    await deleteReleaseBackups(props.envKey, [file]);
    ElMessage.success('备份文件已物理删除');
    emit('refresh');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '备份删除失败');
  } finally {
    deletingBackupFile.value = '';
  }
}
</script>

<template>
  <div class="rm-server-panel" data-testid="release-server-panel">
    <div v-if="!sslOnly" class="rm-spread" style="margin-bottom: 10px; flex-wrap: wrap">
      <div class="rm-seg">
        <button type="button" :class="{ active: envKey === 'test' }" @click="emit('switchEnv', 'test')">
          测试环境 SSL/服务器
        </button>
        <button type="button" :class="{ active: envKey === 'prod' }" @click="emit('switchEnv', 'prod')">
          生产环境 SSL/服务器
        </button>
      </div>
      <span class="rm-muted" style="font-size: 12px"
        >两台环境共用一台 ECS 但进程 / 数据库 / 上传目录 / 密钥完全隔离</span
      >
    </div>

    <div v-if="!overview && !envSummary" class="rm-card rm-loading">正在读取环境与证书配置…</div>

    <template v-else>
      <div class="rm-ssl-grid">
        <div class="rm-card">
          <div class="rm-spread" style="margin-bottom: 10px; flex-wrap: wrap">
            <div>
              <div class="rm-strong" style="font-size: 14px">
                {{ sslOnly ? '' : `${ENV_LABELS[envKey]} · ` }}SSL 证书与域名配置
              </div>
              <div class="rm-subline">当前模式：{{ certMode === 'certbot' ? 'Certbot 自动证书' : '手动上传证书' }}</div>
            </div>
            <div class="rm-seg" data-testid="ssl-mode-seg">
              <button
                type="button"
                :class="{ active: certMode === 'certbot' }"
                data-testid="ssl-mode-certbot"
                @click="switchMode('certbot')"
              >
                Certbot 自动证书
              </button>
              <button
                type="button"
                :class="{ active: certMode === 'manual' }"
                data-testid="ssl-mode-manual"
                @click="switchMode('manual')"
              >
                手动上传证书
              </button>
            </div>
          </div>

          <div v-if="sslError" class="rm-banner danger" data-testid="ssl-apply-error">
            <span class="rm-banner-icon">!</span>
            <span>{{ sslError }}</span>
          </div>
          <div v-if="sslSuccess" class="rm-banner success" data-testid="ssl-apply-success">
            <span class="rm-banner-icon">✓</span>
            <span>{{ sslSuccess }}</span>
          </div>

          <template v-if="certMode === 'manual'">
            <div class="rm-field">
              <label class="rm-field-label">绑定域名（Nginx server_name 与证书 SAN 校验）</label>
              <input
                v-model="domain"
                type="text"
                class="rm-input"
                style="width: 100%"
                data-testid="ssl-domain-input"
                placeholder="example.com"
              />
            </div>
            <div class="rm-radio-cards" style="margin-bottom: 10px">
              <label class="rm-dropzone" style="cursor: pointer">
                <div>
                  <div class="rm-strong" style="font-size: 12px">证书链文件（.crt / .pem）</div>
                  <div class="rm-subline mono">
                    {{
                      certFileName ? `${certFileName} · ${formatBytes(certFileSize)}` : '点击选择证书文件或下方粘贴 PEM'
                    }}
                  </div>
                </div>
                <span class="rm-badge" :class="certPem ? 'green' : ''">{{ certPem ? '已选择' : '未选择' }}</span>
                <input
                  type="file"
                  accept=".crt,.pem"
                  style="display: none"
                  data-testid="ssl-cert-file-input"
                  @change="onFileChange($event, 'cert')"
                />
              </label>
              <label class="rm-dropzone" style="cursor: pointer">
                <div>
                  <div class="rm-strong" style="font-size: 12px">私钥文件（无密码短语 PEM .key）</div>
                  <div class="rm-subline mono">
                    {{
                      keyFileName ? `${keyFileName} · ${formatBytes(keyFileSize)}` : '点击选择私钥文件或下方粘贴 PEM'
                    }}
                  </div>
                </div>
                <span class="rm-badge">{{ keyPem ? '仅传服务器' : '未选择' }}</span>
                <input
                  type="file"
                  accept=".key,.pem"
                  style="display: none"
                  data-testid="ssl-key-file-input"
                  @change="onFileChange($event, 'key')"
                />
              </label>
            </div>
            <div style="margin-bottom: 10px">
              <button type="button" class="rm-btn sm" data-testid="ssl-toggle-pem" @click="showPemText = !showPemText">
                {{ showPemText ? '收起 PEM 文本输入' : '粘贴 PEM 文本（可选）' }}
              </button>
            </div>
            <div v-if="showPemText" class="rm-field">
              <label class="rm-field-label">证书链 PEM 文本</label>
              <textarea
                v-model="certPem"
                class="rm-input mono"
                data-testid="ssl-cert-pem-textarea"
                placeholder="-----BEGIN CERTIFICATE-----"
              ></textarea>
              <label class="rm-field-label" style="margin-top: 8px">私钥 PEM 文本（默认收起，不明文常驻展示）</label>
              <textarea
                v-model="keyPem"
                class="rm-input mono"
                data-testid="ssl-key-pem-textarea"
                placeholder="-----BEGIN PRIVATE KEY-----"
              ></textarea>
            </div>

            <div v-if="appliedCertMeta || sslSuccess" class="rm-check-list" style="margin-bottom: 10px">
              <div>服务端公钥指纹匹配校验已通过</div>
              <div>SAN / CN 域名匹配校验已通过（{{ domain }}）</div>
              <div>证书有效期剩余 {{ certMeta?.daysLeft ?? '—' }} 天</div>
              <div>HTTPS 配置已应用并更新环境台账</div>
            </div>
            <div v-else class="rm-check-list pending" style="margin-bottom: 10px">
              <div>待校验：证书与私钥公钥指纹匹配（应用时由服务端校验）</div>
              <div>待校验：SAN / CN 覆盖当前绑定域名</div>
              <div>待校验：证书有效期未过期</div>
              <div>待执行：写入证书并应用配置（失败不更新数据库记录）</div>
            </div>
          </template>

          <template v-else>
            <div class="rm-field">
              <label class="rm-field-label">绑定域名</label>
              <input
                v-model="domain"
                type="text"
                class="rm-input"
                style="width: 100%"
                data-testid="ssl-domain-input"
                placeholder="example.com"
              />
            </div>
            <div class="rm-card" style="background: var(--lc-surface-raised); margin-bottom: 10px">
              <div class="rm-strong" style="margin-bottom: 4px">Let's Encrypt 自动申请与续期（HTTP-01）</div>
              <div class="rm-text-2" style="font-size: 12px; line-height: 1.6">
                通过 Nginx 临时 webroot 完成域名验证，systemd timer 每日检查，到期前 30 天自动续期并 reload
                Nginx。请确保公网 80 端口与安全组已放行，且目标服务器已配置 Certbot 邮箱。
              </div>
            </div>
          </template>

          <div class="rm-cert-meta" style="margin-top: 11px">
            <template v-if="certMeta">
              <div>
                当前证书颁发者：<b class="mono">{{ certMeta.issuer || certMeta.subject || '—' }}</b>
              </div>
              <div>
                到期时间：<b class="mono"
                  >{{ formatDateTime(certMeta.expireAt || certMeta.validTo) }}（剩余
                  {{ certMeta.daysLeft ?? '—' }} 天）</b
                >
              </div>
              <div>
                证书指纹：<b class="mono" :title="certMeta.fingerprint256">{{ shortFingerprint || '—' }}</b>
              </div>
              <div>
                证书模式：<b class="mono">{{ certMeta.mode || overview?.sslMode || '—' }}</b>
              </div>
            </template>
            <div v-else style="grid-column: 1 / -1" class="rm-muted">
              尚未配置证书元数据（应用证书成功后由服务端返回并保存）
            </div>
          </div>

          <div class="rm-spread" style="margin-top: 12px; flex-wrap: wrap">
            <span class="rm-muted" style="font-size: 11.5px"
              >应用流程：备份旧配置 → 写证书 → nginx -t → reload → 外网校验（测试模式写模拟目录）</span
            >
            <div class="rm-row">
              <button
                type="button"
                class="rm-btn"
                data-testid="ssl-dns-check-btn"
                :disabled="dnsLoading"
                @click="onDnsCheck"
              >
                {{ dnsLoading ? '解析检查中…' : 'DNS 解析检查' }}
              </button>
              <button
                v-if="certMode === 'certbot' && canManageSsl"
                type="button"
                class="rm-btn"
                data-testid="ssl-renew-btn"
                :disabled="renewLoading || submittingSsl"
                @click="onRenewSsl"
              >
                {{ renewLoading ? '正在执行续期…' : '续期证书' }}
              </button>
              <button
                v-if="canManageSsl"
                type="button"
                class="rm-btn primary"
                data-testid="ssl-apply-btn"
                :disabled="submittingSsl"
                @click="onApplySsl"
              >
                {{
                  submittingSsl ? '正在校验并应用…' : certMode === 'certbot' ? '申请/续期并应用' : '保存并应用 HTTPS'
                }}
              </button>
            </div>
          </div>

          <div v-if="dnsError" class="rm-banner warn" style="margin-top: 10px; margin-bottom: 0">{{ dnsError }}</div>
          <div
            v-else-if="dnsResult"
            class="rm-banner"
            :class="dnsBannerClass"
            style="margin-top: 10px; margin-bottom: 0"
            data-testid="ssl-dns-result"
          >
            <span v-if="!dnsHasExpectedTarget">
              未配置目标公网 IP，仅展示解析结果：{{ dnsResult.resolvedIps.join(', ') || '解析失败' }}
            </span>
            <span v-else>
              域名 {{ dnsResult.domain }} 解析 IP：{{ dnsResult.resolvedIps.join(', ') || '无' }} · 期望目标 IP：{{
                dnsResult.expectedIps.join(', ') || dnsResult.expectedHost || '—'
              }}
              <b>· {{ dnsResult.matched ? 'DNS 解析已指向目标 IP' : '当前解析 IP 与目标 IP 不一致' }}</b>
            </span>
          </div>
        </div>

        <div v-if="!sslOnly && isDev">
          <div class="rm-card">
            <div class="rm-spread" style="margin-bottom: 8px">
              <span class="rm-strong">服务器连接与部署配置</span>
              <span class="rm-badge">仅开发环境可改</span>
            </div>
            <template v-if="boundServer">
              <div class="rm-kv-grid" style="grid-template-columns: 1fr">
                <div>
                  服务器名称：<b>{{ boundServer.name }}</b>
                </div>
                <div>
                  SSH 目标：<b class="mono">{{ boundServer.host }}:{{ boundServer.sshPort }}</b>
                </div>
                <div>
                  运行部署账号：<b class="mono">{{ boundServer.username }}</b
                  >（{{ boundServer.authType === 'key' ? '密钥登录' : '密码登录' }} + 受限 sudoers）
                </div>
                <div>
                  登录凭据：<b>{{ boundServer.hasSecret ? '已加密保存（接口不回传明文）' : '未设置' }}</b>
                </div>
                <div>
                  后端监听：<b class="mono">127.0.0.1:{{ overview?.backendPort ?? envSummary?.backendPort }}</b
                  >（不对公网开放）
                </div>
              </div>
            </template>
            <div v-else class="rm-banner warn" style="margin-bottom: 8px">
              当前未绑定 SSH 远端服务器目标，环境使用本地目录模式（切换/发布直接作用于本机
              RELEASE_BASE_DIR）。可在下方绑定或新建服务器目标。
            </div>
            <div class="rm-field" style="margin-top: 8px; margin-bottom: 8px">
              <label class="rm-field-label" style="font-size: 12px">绑定当前环境服务器目标</label>
              <div class="rm-row">
                <select
                  v-model="bindServerId"
                  class="rm-input"
                  style="flex: 1"
                  data-testid="release-bind-server-select"
                  :disabled="!canConfigServer"
                >
                  <option :value="null">未绑定（本地目录模式）</option>
                  <option v-for="s in servers" :key="s.id" :value="s.id">
                    {{ s.name }}（{{ s.host }}:{{ s.sshPort }}）
                  </option>
                </select>
                <button
                  v-if="canConfigServer"
                  type="button"
                  class="rm-btn sm"
                  :disabled="bindingSaving"
                  @click="saveBinding"
                >
                  {{ bindingSaving ? '保存中…' : '保存绑定' }}
                </button>
              </div>
            </div>
            <div v-if="bindError" class="rm-banner danger" style="margin-bottom: 8px">{{ bindError }}</div>
            <div
              v-if="sshTestResult"
              class="rm-banner"
              :class="sshTestResult.ok ? 'success' : 'danger'"
              style="margin-bottom: 8px"
              data-testid="ssh-test-result"
            >
              {{ sshTestResult.text }}
            </div>
            <div
              v-if="bootstrapError"
              class="rm-banner danger"
              style="margin-bottom: 8px"
              data-testid="release-bootstrap-error"
            >
              {{ bootstrapError }}
            </div>
            <div class="rm-row" style="flex-wrap: wrap">
              <template v-if="canConfigServer">
                <button type="button" class="rm-btn sm" :disabled="!boundServer" @click="openServerDialog(boundServer)">
                  编辑连接配置
                </button>
                <button
                  type="button"
                  class="rm-btn sm"
                  data-testid="release-test-ssh-btn"
                  :disabled="!boundServer || testingSsh"
                  @click="onTestSsh"
                >
                  {{ testingSsh ? '测试连接中…' : '测试 SSH 连接' }}
                </button>
                <button
                  type="button"
                  class="rm-btn sm"
                  data-testid="release-new-server-btn"
                  @click="openServerDialog(null)"
                >
                  新建服务器目标
                </button>
                <button
                  type="button"
                  class="rm-btn sm plain-primary"
                  data-testid="release-bootstrap-btn"
                  :disabled="bootstrapLoading"
                  title="通过 SSH 在目标机执行 bootstrap-host.sh 环境初始化"
                  @click="onBootstrapServer"
                >
                  {{ bootstrapLoading ? '正在发起初始化…' : '初始化服务器环境' }}
                </button>
              </template>
            </div>
          </div>
        </div>
      </div>

      <!-- 资源预检卡：开发服务器页与本机 SSL 页均可见（运行按钮权限按角色区分） -->
      <div class="rm-card" style="margin-top: 12px" data-testid="release-precheck-card">
        <div class="rm-spread" style="margin-bottom: 8px">
          <span class="rm-strong">服务器基础环境与资源预检</span>
          <span v-if="precheckResult" class="rm-badge" :class="precheckResult.ok ? 'green' : 'amber'">
            {{ precheckResult.ok ? '预检完成（无失败项）' : '存在失败项' }}
          </span>
          <span v-else class="rm-badge">尚未运行预检</span>
        </div>
        <div v-if="precheckResult" class="rm-precheck-list">
          <div v-for="item in precheckResult.items" :key="item.key">
            <span>
              <b
                :style="{
                  color:
                    item.level === 'ok'
                      ? 'var(--lc-success-text)'
                      : item.level === 'fail'
                        ? 'var(--lc-danger)'
                        : 'var(--lc-signal-text)',
                }"
              >
                {{ item.level === 'ok' ? '✓' : item.level === 'fail' ? '✕' : '!' }}
              </b>
              {{ item.label }}
            </span>
            <b class="mono rm-text-2" style="font-weight: 500; text-align: right; font-size: 11.5px">{{
              item.detail
            }}</b>
          </div>
        </div>
        <div v-else class="rm-precheck-list">
          <div class="rm-subline" data-testid="release-precheck-empty-tip">
            尚未运行预检（将真实探测服务器组件与目录状态）
          </div>
          <div>
            <span>环境目标模式</span
            ><b class="mono rm-text-2">{{ isDev && boundServer ? 'SSH 远端目标' : '本机文件系统目标' }}</b>
          </div>
          <div>
            <span>绑定域名</span><b class="mono rm-text-2">{{ domain || '—' }}</b>
          </div>
          <div>
            <span>后端端口</span
            ><b class="mono rm-text-2">{{ overview?.backendPort ?? envSummary?.backendPort ?? '—' }}</b>
          </div>
        </div>
        <div v-if="precheckError" class="rm-banner danger" style="margin-top: 8px; margin-bottom: 0">
          {{ precheckError }}
        </div>
        <div class="rm-row" style="margin-top: 10px">
          <button
            v-if="canRunPrecheck"
            type="button"
            class="rm-btn sm"
            data-testid="release-precheck-btn"
            :disabled="precheckLoading"
            @click="onRunPrecheck"
          >
            {{ precheckLoading ? '正在运行预检…' : precheckResult ? '重新运行预检' : '运行预检' }}
          </button>
          <span v-else class="rm-muted" style="font-size: 12px">需服务器配置按钮权限运行远端预检</span>
        </div>
      </div>

      <div class="rm-card" style="margin-top: 12px" data-testid="release-backups-card">
        <div class="rm-spread" style="margin-bottom: 8px; flex-wrap: wrap">
          <div>
            <span class="rm-strong">数据库备份与灾难恢复</span>
            <span class="rm-subline" style="margin-left: 10px; display: inline"
              >每次发布/切换前自动 mysqldump · 普通版本切换绝不自动还原数据库</span
            >
          </div>
          <span class="rm-muted" style="font-size: 12px">默认保留最近 20 份自动备份</span>
        </div>
        <div class="rm-table-wrap">
          <table class="rm-table">
            <thead>
              <tr>
                <th>备份文件</th>
                <th>备份时间</th>
                <th>大小</th>
                <th v-if="canManageSsl || (isDev && canConfigServer)" style="text-align: right">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!overview || overview.backups.length === 0">
                <td colspan="4" class="rm-muted" style="text-align: center; padding: 16px">
                  暂无备份文件（版本切换/发布前会自动生成）
                </td>
              </tr>
              <tr v-for="b in overview?.backups ?? []" :key="b.file">
                <td class="mono">{{ b.file }}</td>
                <td class="mono">{{ formatDateTime(b.createdAt || b.mtime) }}</td>
                <td class="mono">{{ formatBytes(b.sizeBytes) }}</td>
                <td v-if="canManageSsl || (isDev && canConfigServer)" style="text-align: right; white-space: nowrap">
                  <template v-if="canManageSsl">
                    <button
                      type="button"
                      class="rm-btn text"
                      :disabled="downloadingFile === b.file"
                      :data-backup-file="b.file"
                      data-testid="release-backup-download"
                      @click="onDownloadBackup(b.file)"
                    >
                      {{ downloadingFile === b.file ? '下载中…' : '下载' }}
                    </button>
                  </template>
                  <button
                    v-if="isDev && canConfigServer"
                    type="button"
                    class="rm-btn text danger"
                    data-testid="release-restore-btn"
                    :data-backup-file="b.file"
                    @click="emit('openRestore', b.file)"
                  >
                    从备份恢复
                  </button>
                  <template v-if="canManageSsl">
                    <button
                      type="button"
                      class="rm-btn text danger"
                      :disabled="deletingBackupFile === b.file"
                      :data-backup-file="b.file"
                      data-testid="release-backup-delete"
                      @click="onDeleteBackup(b.file)"
                    >
                      物理删除
                    </button>
                  </template>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- 服务器编辑/新建弹窗 -->
    <div
      v-if="serverDialogOpen"
      class="rm-overlay"
      data-testid="server-form-overlay"
      @click.self="serverDialogOpen = false"
    >
      <div class="rm-modal w620" data-testid="server-form-dialog">
        <div class="rm-modal-head">
          <h3>{{ serverForm.id === null ? '新建服务器目标' : '编辑服务器连接配置' }}</h3>
          <button type="button" class="rm-modal-close" aria-label="关闭" @click="serverDialogOpen = false">✕</button>
        </div>
        <div class="rm-modal-body">
          <div v-if="serverFormError" class="rm-banner danger" data-testid="server-form-error">
            {{ serverFormError }}
          </div>
          <div class="rm-radio-cards">
            <div class="rm-field">
              <label class="rm-field-label">服务器名称</label>
              <input
                v-model="serverForm.name"
                class="rm-input"
                style="width: 100%"
                data-testid="server-form-name"
                placeholder="生产 ECS"
              />
            </div>
            <div class="rm-field">
              <label class="rm-field-label">主机 IP / 域名</label>
              <input
                v-model="serverForm.host"
                class="rm-input mono"
                style="width: 100%"
                data-testid="server-form-host"
                placeholder="192.0.2.10"
              />
            </div>
          </div>
          <div class="rm-radio-cards">
            <div class="rm-field">
              <label class="rm-field-label">SSH 端口</label>
              <input
                v-model.number="serverForm.sshPort"
                type="number"
                min="1"
                max="65535"
                class="rm-input"
                style="width: 100%"
                data-testid="server-form-port"
              />
            </div>
            <div class="rm-field">
              <label class="rm-field-label">SSH 登录账号</label>
              <input
                v-model="serverForm.username"
                class="rm-input mono"
                style="width: 100%"
                data-testid="server-form-username"
              />
            </div>
          </div>
          <div class="rm-field">
            <label class="rm-field-label">认证方式</label>
            <select
              v-model="serverForm.authType"
              class="rm-input"
              style="width: 100%"
              data-testid="server-form-authtype"
            >
              <option value="key">密钥（PEM 私钥）</option>
              <option value="password">密码</option>
            </select>
          </div>
          <div class="rm-field">
            <label class="rm-field-label">{{
              serverForm.authType === 'key' ? 'SSH 私钥（PEM，加密保存）' : 'SSH 密码（加密保存）'
            }}</label>
            <textarea
              v-if="serverForm.authType === 'key'"
              v-model="serverForm.secret"
              rows="4"
              class="rm-input mono"
              style="width: 100%"
              data-testid="server-form-secret"
              :placeholder="
                serverForm.id !== null
                  ? '留空则保持已保存凭据不变'
                  : '粘贴完整 PEM 私钥文本（-----BEGIN ... PRIVATE KEY-----）'
              "
            ></textarea>
            <div v-else class="rm-row">
              <input
                v-model="serverForm.secret"
                :type="showServerSecret ? 'text' : 'password'"
                class="rm-input mono"
                style="flex: 1"
                data-testid="server-form-secret"
                :placeholder="serverForm.id !== null ? '留空则保持已保存凭据不变' : '输入密码'"
              />
              <button type="button" class="rm-btn sm" @click="showServerSecret = !showServerSecret">
                {{ showServerSecret ? '隐藏' : '显示' }}
              </button>
            </div>
            <div class="rm-subline">
              凭据经 AES-256-GCM 加密入库，接口绝不回传明文；{{
                serverForm.authType === 'key' ? '请粘贴完整 PEM 私钥内容' : ''
              }}
            </div>
          </div>
          <div
            v-if="serverForm.id !== null && serverForm.hostKeyFingerprint"
            class="rm-field"
            data-testid="server-form-fingerprint"
          >
            <label class="rm-field-label">已信任主机指纹（TOFU）</label>
            <div class="rm-fingerprint-box">
              <span class="mono" data-testid="server-form-fingerprint-value">{{ serverForm.hostKeyFingerprint }}</span>
              <button
                type="button"
                class="rm-btn sm"
                data-testid="server-reset-fingerprint-btn"
                :disabled="resettingHostKey || serverSaving"
                @click="resetHostKey"
              >
                {{ resettingHostKey ? '重置中…' : '重置主机指纹' }}
              </button>
            </div>
            <div class="rm-subline">
              首次连接学习并持久化；主机指纹变化会拒绝连接。仅在人工核对服务器身份（如合法重装更换主机密钥）后重置，下次连接会重新学习。
            </div>
          </div>
          <div class="rm-field">
            <label class="rm-field-label">备注</label>
            <input v-model="serverForm.remark" class="rm-input" style="width: 100%" placeholder="可选" />
          </div>
          <label
            v-if="serverForm.id === null"
            class="rm-row"
            style="cursor: pointer; color: var(--lc-text-2); font-size: 12.5px"
          >
            <input v-model="serverForm.bindAfterCreate" type="checkbox" class="rm-checkbox" />
            保存后立即绑定到当前{{ ENV_LABELS[envKey] }}（环境将由本地目录模式切换为 SSH 远端模式）
          </label>
        </div>
        <div class="rm-modal-foot">
          <span class="rm-muted" style="font-size: 11.5px">绑定远端后该环境的概览与操作将通过 SSH 执行</span>
          <div class="rm-row">
            <button type="button" class="rm-btn" @click="serverDialogOpen = false">取消</button>
            <button
              type="button"
              class="rm-btn primary"
              data-testid="server-form-save"
              :disabled="serverSaving"
              @click="saveServerForm"
            >
              {{ serverSaving ? '保存中…' : '保存服务器配置' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
