export interface ReleaseVersionJson {
  releaseId: string;
  version: string;
  gitSha: string;
  dirty: boolean;
  buildTime: string;
  remark: string;
}

export interface ReleaseMeta extends ReleaseVersionJson {
  /** 解压目录内容清单摘要（排除 release-meta.json 自身） */
  sha256: string;
  /** 解压目录文件总字节数（不含 release-meta.json） */
  sizeBytes: number;
  createdBy?: string;
  gitBranch?: string;
}

export interface BuildReleaseOptions {
  projectRoot?: string;
  workDir?: string;
  releaseId?: string;
  remark?: string;
  /** 默认 true；false 时复用已有 web/dist 与 server/dist */
  build?: boolean;
  outDir?: string;
  createdBy?: string;
}

export interface BuildReleaseResult {
  releaseId: string;
  releaseDir: string;
  tarballPath: string;
  /** tar.gz 归档字节数 */
  sizeBytes: number;
  /** tar.gz 归档 SHA-256 */
  sha256: string;
  meta: ReleaseMeta;
  workDir: string;
  cleanup: () => Promise<void>;
}

export function buildRelease(options?: BuildReleaseOptions): Promise<BuildReleaseResult>;
export function removePathSync(target: string): void;
