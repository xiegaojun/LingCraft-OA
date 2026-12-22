export interface DedupeResult {
  releaseId: string;
  scannedFiles: number;
  linkedFiles: number;
  savedBytes: number;
}

export interface ReleaseDiskStatItem {
  releaseId: string;
  exclusiveBytes: number;
  sharedBytes: number;
  logicalBytes: number;
  inodeCount: number;
}

export interface ReleaseDiskStats {
  releasesRoot: string;
  releaseCount: number;
  byRelease: ReleaseDiskStatItem[];
  totals: {
    exclusiveBytesSum: number;
    physicalUniqueBytes: number;
  };
}

export function dedupeReleaseFiles(releasesRoot: string, releaseId: string): DedupeResult;
export function computeReleaseDiskStats(releasesRoot: string): ReleaseDiskStats;
