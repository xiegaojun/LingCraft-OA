import crypto from 'node:crypto';
import { ApiError } from '../../../lib/api_response.ts';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function deriveKey(secretMaterial: string): Buffer {
  if (!secretMaterial) {
    throw new ApiError(500, '缺少凭据加密密钥配置');
  }
  return crypto.createHash('sha256').update(secretMaterial, 'utf8').digest();
}

/** AES-256-GCM 加密凭据：输出 base64url(iv).base64url(tag).base64url(cipher) 三段点分隔格式 */
export function encryptSecret(plain: string, secretMaterial: string): string {
  const key = deriveKey(secretMaterial);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64url'), tag.toString('base64url'), encrypted.toString('base64url')].join('.');
}

/** AES-256-GCM 解密凭据：密文损坏/格式非法时抛 ApiError(500)，绝不泄露原文 */
export function decryptSecret(cipherText: string, secretMaterial: string): string {
  try {
    const parts = cipherText.split('.');
    if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
      throw new Error('bad cipher format');
    }
    const [ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    const data = Buffer.from(dataB64, 'base64url');
    if (iv.length !== IV_LENGTH || tag.length !== 16 || data.length === 0) {
      throw new Error('bad cipher segment length');
    }
    const key = deriveKey(secretMaterial);
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(500, '凭据解密失败，请检查 DEPLOY_SECRET_KEY 配置');
  }
}
