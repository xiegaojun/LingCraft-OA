export interface CertificateMeta {
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  expireAt: string;
  daysLeft: number;
  fingerprint256: string;
  fingerprint: string;
  serialNumber: string;
  updatedAt: string;
}

export function parseCertificatePem(pem: string | Buffer, now?: Date): CertificateMeta;
export function readCertificateMeta(certPath: string, now?: Date): CertificateMeta;
