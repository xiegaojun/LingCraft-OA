#!/usr/bin/env node
/**
 * 使用 Node 内置 crypto.X509Certificate 解析 PEM 证书元数据（纯 JS、跨平台，后端可直接 import）。
 * 只读取公开证书 PEM，绝不接收或输出私钥。
 *
 * CLI: node ssl-cert-meta.mjs <cert.pem>
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/**
 * @param {string | Buffer} pem
 * @param {Date} [now]
 */
export function parseCertificatePem(pem, now = new Date()) {
  const cert = new crypto.X509Certificate(pem);
  const daysLeft = Math.ceil((cert.validToDate.getTime() - now.getTime()) / 86_400_000);
  return {
    subject: cert.subject,
    issuer: cert.issuer,
    validFrom: cert.validFromDate.toISOString(),
    validTo: cert.validTo,
    expireAt: cert.validToDate.toISOString(),
    daysLeft,
    fingerprint256: cert.fingerprint256,
    fingerprint: cert.fingerprint256,
    serialNumber: cert.serialNumber,
    updatedAt: now.toISOString(),
  };
}

/**
 * @param {string} certPath
 * @param {Date} [now]
 */
export function readCertificateMeta(certPath, now = new Date()) {
  return parseCertificatePem(fs.readFileSync(certPath), now);
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const certPath = process.argv[2];
  if (!certPath) {
    process.stderr.write('用法: node ssl-cert-meta.mjs <cert.pem>\n');
    process.exit(1);
  }
  try {
    process.stdout.write(`${JSON.stringify(readCertificateMeta(path.resolve(certPath)), null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`解析证书失败: ${err?.message || err}\n`);
    process.exit(1);
  }
}
