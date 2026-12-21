<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { ApiError } from '@/api/http';
import { changePassword, fetchProfile, removeAvatar, updateProfile, uploadAvatar } from '@/api/profile';
import { useAuthStore } from '@/stores/auth';
import { avatarColor, avatarInitial } from '@/utils/avatar';
import { isValidIdCard } from '@/utils/idcard';
import type { MenuItem, ProfileInfo } from '@/types/api';

/**
 * 个人中心页面：在「个人中心」内置菜单的窗口中渲染。
 * 展示头像（已上传图片圆形裁切显示；未上传时为首字母彩色头像）、账号与所属部门；
 * 可上传/更换/恢复默认头像（JPG/PNG/WebP ≤2MB，任务栏同步）；
 * 可编辑本人姓名/手机/邮箱/身份证号并保存（身份证号选填，18 位国标校验与用户管理共用同一规则与提示）；
 * 修改密码需提供正确原密码，成功后旧密码失效。所有操作仅作用于当前登录用户本人。
 */
const props = defineProps<{
  menu: MenuItem;
}>();

const auth = useAuthStore();
const canSaveProfile = computed(() => auth.hasMenuButton(props.menu.id, 'saveProfile'));
const canChangePassword = computed(() => auth.hasMenuButton(props.menu.id, 'changePassword'));

const profile = ref<ProfileInfo | null>(null);
const loading = ref(true);
const loadError = ref('');

const profileForm = reactive({ name: '', phone: '', email: '', idCard: '' });
const profileError = ref('');
const profileSaving = ref(false);

const passwordForm = reactive({ oldPassword: '', newPassword: '' });
const passwordError = ref('');
const passwordSaving = ref(false);

const displayName = computed(() => profile.value?.name ?? '');
const avatarInitials = computed(() => avatarInitial(displayName.value));
const avatarBackground = computed(() => avatarColor(displayName.value));
/** 所属部门（主部门在前）：展示全部所属部门，主部门标注「主部门」；未分配时显示「未分配部门」 */
const deptLabel = computed(() => {
  const info = profile.value;
  if (!info) {
    return '未分配部门';
  }
  const names = info.deptNames ?? (info.deptName ? [info.deptName] : []);
  if (names.length === 0) {
    return '未分配部门';
  }
  if (names.length === 1) {
    return names[0];
  }
  const primaryId = info.primaryDeptId ?? info.deptId ?? null;
  const ids = info.deptIds ?? [];
  return names
    .map((name, index) => (primaryId !== null && ids[index] === primaryId ? `${name}（主部门）` : name))
    .join('、');
});
const hasAvatar = computed(() => Boolean(profile.value?.avatarUrl));

const ALLOWED_AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const AVATAR_MAX_SIZE = 2 * 1024 * 1024;
const avatarInputRef = ref<HTMLInputElement | null>(null);
const avatarUploading = ref(false);
const avatarRemoving = ref(false);
const avatarError = ref('');

function triggerAvatarUpload(): void {
  avatarError.value = '';
  avatarInputRef.value?.click();
}

/** 上传/更换头像：先做客户端类型与大小校验，再提交服务端保存（成功同步任务栏当前用户头像） */
async function handleAvatarChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) {
    return;
  }
  avatarError.value = '';
  if (!ALLOWED_AVATAR_TYPES.includes(file.type)) {
    avatarError.value = '仅支持 JPG/PNG/WebP 格式的图片';
    return;
  }
  if (file.size > AVATAR_MAX_SIZE) {
    avatarError.value = '头像图片不能超过 2MB';
    return;
  }
  if (avatarUploading.value) {
    return;
  }
  avatarUploading.value = true;
  try {
    const updated = await uploadAvatar(file);
    applyProfile(updated);
    await auth.loadCurrentUser().catch(() => undefined);
    ElMessage.success('头像已更新');
  } catch (error) {
    avatarError.value = error instanceof ApiError ? error.message : '头像上传失败，请稍后重试';
  } finally {
    avatarUploading.value = false;
  }
}

/** 恢复默认头像：清除服务端头像引用并回退首字母头像，同步任务栏 */
async function handleAvatarReset(): Promise<void> {
  if (avatarRemoving.value) {
    return;
  }
  avatarRemoving.value = true;
  avatarError.value = '';
  try {
    const updated = await removeAvatar();
    applyProfile(updated);
    await auth.loadCurrentUser().catch(() => undefined);
    ElMessage.success('已恢复默认头像');
  } catch (error) {
    avatarError.value = error instanceof ApiError ? error.message : '操作失败，请稍后重试';
  } finally {
    avatarRemoving.value = false;
  }
}

function applyProfile(info: ProfileInfo): void {
  profile.value = info;
  profileForm.name = info.name;
  profileForm.phone = info.phone ?? '';
  profileForm.email = info.email ?? '';
  profileForm.idCard = info.idCard ?? '';
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    applyProfile(await fetchProfile());
  } catch (error) {
    loadError.value = error instanceof ApiError ? error.message : '个人资料加载失败，请稍后重试';
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void load();
});

async function handleSaveProfile(): Promise<void> {
  if (profileSaving.value) {
    return;
  }
  profileError.value = '';
  const idCard = profileForm.idCard.trim();
  // 身份证号非必填；填写时按 18 位国标校验（与服务端/用户管理共用规则与错误提示）
  if (idCard && !isValidIdCard(idCard)) {
    profileError.value = '身份证号格式不正确';
    return;
  }
  profileSaving.value = true;
  try {
    const updated = await updateProfile({
      name: profileForm.name.trim(),
      phone: profileForm.phone.trim(),
      email: profileForm.email.trim(),
      idCard,
    });
    applyProfile(updated);
    // 同步任务栏等处展示的当前用户姓名（/api/auth/me 实时读取）
    await auth.loadCurrentUser().catch(() => undefined);
    ElMessage.success('个人资料已保存');
  } catch (error) {
    profileError.value = error instanceof ApiError ? error.message : '保存失败，请稍后重试';
  } finally {
    profileSaving.value = false;
  }
}

async function handleChangePassword(): Promise<void> {
  if (passwordSaving.value) {
    return;
  }
  passwordError.value = '';
  passwordSaving.value = true;
  try {
    await changePassword({ oldPassword: passwordForm.oldPassword, newPassword: passwordForm.newPassword });
    passwordForm.oldPassword = '';
    passwordForm.newPassword = '';
    ElMessage.success('密码已修改');
  } catch (error) {
    passwordError.value = error instanceof ApiError ? error.message : '修改失败，请稍后重试';
  } finally {
    passwordSaving.value = false;
  }
}
</script>

<template>
  <div class="profile-page" data-testid="profile-page">
    <div v-if="loadError" class="profile-load-error" data-testid="profile-load-error">
      <span>{{ loadError }}</span>
      <el-button size="small" type="primary" @click="load">重新加载</el-button>
    </div>

    <div v-else v-loading="loading" class="profile-layout">
      <section class="profile-summary">
        <div class="profile-avatar-wrap">
          <div
            class="profile-avatar"
            :class="{ 'is-image': hasAvatar }"
            :style="hasAvatar ? undefined : { backgroundColor: avatarBackground }"
            data-testid="profile-avatar"
          >
            <img
              v-if="profile?.avatarUrl"
              class="profile-avatar-image"
              :src="profile.avatarUrl"
              alt="头像"
              data-testid="profile-avatar-image"
            />
            <template v-else>{{ avatarInitials }}</template>
          </div>
          <input
            ref="avatarInputRef"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            class="profile-avatar-input"
            data-testid="profile-avatar-input"
            @change="handleAvatarChange"
          />
          <div class="profile-avatar-actions">
            <el-button
              size="small"
              :loading="avatarUploading"
              data-testid="profile-avatar-upload-btn"
              @click="triggerAvatarUpload"
            >
              {{ hasAvatar ? '更换头像' : '上传头像' }}
            </el-button>
            <el-button
              v-if="hasAvatar"
              size="small"
              :loading="avatarRemoving"
              data-testid="profile-avatar-reset-btn"
              @click="handleAvatarReset"
            >
              恢复默认头像
            </el-button>
          </div>
          <p v-if="avatarError" class="profile-avatar-error" data-testid="profile-avatar-error">
            {{ avatarError }}
          </p>
          <p class="profile-avatar-hint">支持 JPG/PNG/WebP，不超过 2MB，圆形裁切显示</p>
        </div>
        <div class="profile-identity">
          <h2 class="profile-name" data-testid="profile-display-name">{{ displayName }}</h2>
          <p class="profile-meta">
            <span class="profile-meta-item">
              <span class="profile-meta-label">账号</span>
              <span class="profile-username" data-testid="profile-username">{{ profile?.username ?? '' }}</span>
              <el-tag v-if="profile?.isSuperAdmin" size="small" type="warning" class="profile-admin-tag">超管</el-tag>
            </span>
            <span class="profile-meta-item">
              <span class="profile-meta-label">所属部门</span>
              <span class="profile-dept" data-testid="profile-dept">{{ deptLabel }}</span>
            </span>
          </p>
        </div>
      </section>

      <div class="profile-columns">
        <section class="profile-card">
          <h3 class="profile-section-title">基本资料</h3>
          <el-alert
            v-if="profileError"
            :title="profileError"
            type="error"
            :closable="false"
            show-icon
            class="profile-alert"
            data-testid="profile-form-error"
          />
          <el-form
            label-width="72px"
            class="profile-form"
            data-testid="profile-form"
            @submit.prevent="handleSaveProfile"
          >
            <el-form-item label="账号">
              <span class="profile-readonly">{{ profile?.username ?? '' }}</span>
            </el-form-item>
            <el-form-item label="部门">
              <span class="profile-readonly">{{ deptLabel }}</span>
            </el-form-item>
            <el-form-item label="姓名" required>
              <el-input
                v-model="profileForm.name"
                placeholder="请输入姓名"
                maxlength="64"
                autocomplete="off"
                data-testid="profile-form-name"
              />
            </el-form-item>
            <el-form-item label="手机">
              <el-input
                v-model="profileForm.phone"
                placeholder="选填"
                maxlength="32"
                autocomplete="off"
                data-testid="profile-form-phone"
              />
            </el-form-item>
            <el-form-item label="邮箱">
              <el-input
                v-model="profileForm.email"
                placeholder="选填"
                maxlength="128"
                autocomplete="off"
                data-testid="profile-form-email"
              />
            </el-form-item>
            <el-form-item label="身份证号">
              <el-input
                v-model="profileForm.idCard"
                placeholder="选填，18 位身份证号"
                maxlength="18"
                autocomplete="off"
                data-testid="profile-form-idcard"
              />
            </el-form-item>
            <div class="profile-actions">
              <el-button
                v-if="canSaveProfile"
                type="primary"
                size="small"
                :loading="profileSaving"
                data-testid="profile-form-submit"
                @click="handleSaveProfile"
              >
                保存资料
              </el-button>
            </div>
          </el-form>
        </section>

        <section class="profile-card">
          <h3 class="profile-section-title">修改密码</h3>
          <el-alert
            v-if="passwordError"
            :title="passwordError"
            type="error"
            :closable="false"
            show-icon
            class="profile-alert"
            data-testid="profile-password-error"
          />
          <el-form
            label-width="72px"
            class="profile-form"
            data-testid="profile-password-form"
            @submit.prevent="handleChangePassword"
          >
            <el-form-item label="原密码" required>
              <el-input
                v-model="passwordForm.oldPassword"
                type="password"
                show-password
                placeholder="请输入原密码"
                maxlength="64"
                autocomplete="new-password"
                data-testid="profile-password-old"
              />
            </el-form-item>
            <el-form-item label="新密码" required>
              <el-input
                v-model="passwordForm.newPassword"
                type="password"
                show-password
                placeholder="6-64 个字符"
                maxlength="64"
                autocomplete="new-password"
                data-testid="profile-password-new"
              />
            </el-form-item>
            <div class="profile-actions">
              <el-button
                v-if="canChangePassword"
                type="primary"
                size="small"
                :loading="passwordSaving"
                data-testid="profile-password-submit"
                @click="handleChangePassword"
              >
                修改密码
              </el-button>
            </div>
          </el-form>
          <p class="profile-hint">修改密码需提供正确的原密码；成功后旧密码失效，请使用新密码登录。</p>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.profile-page {
  padding: 14px 16px 18px;
  user-select: text;
}

.profile-layout {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.profile-summary {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 16px 18px;
  border-radius: var(--lc-radius-lg);
  border: 1px solid var(--lc-border);
  background: linear-gradient(135deg, var(--lc-surface) 0%, var(--lc-surface-raised) 100%);
}

.profile-avatar-wrap {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  width: 148px;
}

.profile-avatar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  overflow: hidden;
  color: var(--lc-avatar-text);
  font-size: 28px;
  font-weight: 700;
  line-height: 1;
  box-shadow: var(--lc-shadow-avatar);
}

.profile-avatar.is-image {
  background: var(--lc-surface-raised);
}

.profile-avatar-image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 50%;
}

.profile-avatar-input {
  display: none;
}

.profile-avatar-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 4px;
}

.profile-avatar-error {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--lc-danger-text);
  text-align: center;
}

.profile-avatar-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--lc-text-muted);
  text-align: center;
}

.profile-identity {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.profile-name {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--lc-text);
  line-height: 1.2;
  overflow-wrap: anywhere;
}

.profile-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
  margin: 0;
  font-size: 13px;
  color: var(--lc-text-3);
}

.profile-meta-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.profile-meta-label {
  color: var(--lc-text-muted);
}

.profile-username {
  font-weight: 600;
  color: var(--lc-text);
}

.profile-dept {
  color: var(--lc-text);
}

.profile-admin-tag {
  margin: 0;
}

.profile-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: start;
}

@media (max-width: 640px) {
  .profile-columns {
    grid-template-columns: minmax(0, 1fr);
  }
}

.profile-card {
  min-width: 0;
  padding: 14px 16px 16px;
  border-radius: var(--lc-radius-lg);
  border: 1px solid var(--lc-border);
  background: var(--lc-surface);
  box-shadow: var(--lc-shadow-sm);
}

.profile-section-title {
  margin: 0 0 12px;
  padding-left: 8px;
  border-left: 3px solid var(--lc-signal);
  font-size: 14px;
  font-weight: 600;
  color: var(--lc-text);
  line-height: 1.2;
}

.profile-alert {
  margin-bottom: 12px;
}

.profile-form :deep(.el-form-item) {
  margin-bottom: 12px;
}

.profile-readonly {
  color: var(--lc-text-2);
}

.profile-actions {
  display: flex;
  justify-content: flex-end;
}

.profile-hint {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--lc-text-muted);
}
</style>
