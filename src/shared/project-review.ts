import type {
  ExportModuleKind,
  ExportRecord,
  ExportReviewStatus,
  Project,
  QueuedJob
} from './types';
import {
  getExportRecordBatchFolderLabel,
  inferExportRecordModule
} from './export-naming';

export type ProjectLifecycleStatus = 'processing' | 'failed' | 'completed' | 'draft';
export type ProjectStatusFilterValue = 'all' | ProjectLifecycleStatus;
export type ProjectSortBy = 'updated' | 'exports' | 'cost' | 'name';
export type ExportSortBy = 'newest' | 'review' | 'duration' | 'size';

export function normalizeExportReviewStatus(raw: unknown): ExportReviewStatus {
  if (raw === 'picked' || raw === 'published' || raw === 'rejected' || raw === 'pending') {
    return raw;
  }
  return 'pending';
}

export function getProjectLifecycleStatus(
  proj: Project,
  queue: QueuedJob[]
): ProjectLifecycleStatus {
  if (queue.some((j) => j.projectID === proj.id)) return 'processing';
  if (proj.lastError) return 'failed';
  if (proj.exports.length > 0 || proj.clips.length > 0) return 'completed';
  return 'draft';
}

export interface ProjectAIUsageSummary {
  voiceCost: number;
  aiCost: number;
  totalCost: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  budget: number;
  budgetPercent: number;
  isNearBudget: boolean;
}

export function summarizeProjectAIUsage(proj: Project): ProjectAIUsageSummary {
  let voiceCost = Number.isFinite(proj.extraVoiceCost) ? Math.max(0, proj.extraVoiceCost!) : 0;
  let aiCost = Number.isFinite(proj.extraAiCost) ? Math.max(0, proj.extraAiCost!) : 0;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const s of proj.sources) {
    voiceCost += Number.isFinite(s.voiceCost) ? s.voiceCost : 0;
    aiCost += Number.isFinite(s.aiCost) ? s.aiCost : 0;
    inputTokens += Number.isFinite(s.inputTokens) ? s.inputTokens : 0;
    outputTokens += Number.isFinite(s.outputTokens) ? s.outputTokens : 0;
  }
  const totalCost = voiceCost + aiCost;
  const budget = Number.isFinite(proj.budget) && proj.budget > 0 ? proj.budget : 0;
  const budgetPercent = budget > 0 ? Math.min(100, Math.round((totalCost / budget) * 100)) : 0;
  return {
    voiceCost,
    aiCost,
    totalCost,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    budget,
    budgetPercent,
    isNearBudget: budget > 0 && totalCost / budget >= 0.85
  };
}

export interface ProjectExportsSummary {
  totalCount: number;
  existingCount: number;
  missingCount: number;
  diskBytes: number;
  reviewCounts: Record<ExportReviewStatus, number>;
  moduleCounts: Record<ExportModuleKind, number>;
}

export function summarizeProjectExports(proj: Project): ProjectExportsSummary {
  const reviewCounts: Record<ExportReviewStatus, number> = {
    pending: 0,
    picked: 0,
    published: 0,
    rejected: 0
  };
  const moduleCounts: Record<ExportModuleKind, number> = {
    montage: 0,
    effects: 0,
    stitch: 0
  };
  let existingCount = 0;
  let missingCount = 0;
  let diskBytes = 0;

  for (const rec of proj.exports) {
    const rev = normalizeExportReviewStatus(rec.reviewStatus);
    reviewCounts[rev] += 1;
    const mod = inferExportRecordModule(rec);
    moduleCounts[mod] += 1;
    if (rec.existsOnDisk === false) {
      missingCount += 1;
    } else {
      existingCount += 1;
      if (Number.isFinite(rec.fileSizeBytes) && rec.fileSizeBytes > 0) {
        diskBytes += rec.fileSizeBytes;
      }
    }
  }

  return {
    totalCount: proj.exports.length,
    existingCount,
    missingCount,
    diskBytes,
    reviewCounts,
    moduleCounts
  };
}

export function filterAndSortProjects(params: {
  projects: Project[];
  queue: QueuedJob[];
  archived: boolean;
  statusFilter: ProjectStatusFilterValue;
  search: string;
  sortBy: ProjectSortBy;
}): Project[] {
  const q = params.search.trim().toLowerCase();
  const filtered = params.projects.filter((p) => {
    const isArch = Boolean(p.archived);
    if (isArch !== params.archived) return false;
    if (params.statusFilter !== 'all') {
      const st = getProjectLifecycleStatus(p, params.queue);
      if (st !== params.statusFilter) return false;
    }
    if (q && !p.name.toLowerCase().includes(q)) return false;
    return true;
  });

  filtered.sort((a, b) => {
    if (!params.archived && Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    if (params.sortBy === 'exports') {
      if (b.exports.length !== a.exports.length) return b.exports.length - a.exports.length;
    } else if (params.sortBy === 'cost') {
      const diff = summarizeProjectAIUsage(b).totalCost - summarizeProjectAIUsage(a).totalCost;
      if (Math.abs(diff) > 1e-9) return diff;
    } else if (params.sortBy === 'name') {
      return a.name.localeCompare(b.name, 'zh-CN');
    }
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  return filtered;
}

const REVIEW_SORT_ORDER: Record<ExportReviewStatus, number> = {
  picked: 0,
  published: 1,
  pending: 2,
  rejected: 3
};

export function filterAndSortExports(params: {
  exports: ExportRecord[];
  moduleFilter: 'all' | ExportModuleKind;
  reviewFilter: 'all' | ExportReviewStatus;
  hideRejected: boolean;
  search: string;
  sortBy: ExportSortBy;
}): ExportRecord[] {
  const q = params.search.trim().toLowerCase();
  const filtered = params.exports.filter((rec) => {
    const mod = inferExportRecordModule(rec);
    if (params.moduleFilter !== 'all' && mod !== params.moduleFilter) return false;
    const rev = normalizeExportReviewStatus(rec.reviewStatus);
    if (params.reviewFilter !== 'all' && rev !== params.reviewFilter) return false;
    if (params.hideRejected && rev === 'rejected' && params.reviewFilter !== 'rejected') {
      return false;
    }
    if (q) {
      const batch = getExportRecordBatchFolderLabel(rec.path).toLowerCase();
      const hit =
        rec.title.toLowerCase().includes(q) ||
        (rec.styleLabel || '').toLowerCase().includes(q) ||
        batch.includes(q);
      if (!hit) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (params.sortBy === 'review') {
      const ra = REVIEW_SORT_ORDER[normalizeExportReviewStatus(a.reviewStatus)];
      const rb = REVIEW_SORT_ORDER[normalizeExportReviewStatus(b.reviewStatus)];
      if (ra !== rb) return ra - rb;
    } else if (params.sortBy === 'duration') {
      if ((b.duration || 0) !== (a.duration || 0)) return (b.duration || 0) - (a.duration || 0);
    } else if (params.sortBy === 'size') {
      if ((b.fileSizeBytes || 0) !== (a.fileSizeBytes || 0)) {
        return (b.fileSizeBytes || 0) - (a.fileSizeBytes || 0);
      }
    }
    return (b.createdAt || 0) - (a.createdAt || 0);
  });

  return filtered;
}

export function parentDirOfPath(filePath: string): string {
  const trimmed = (filePath || '').trim();
  if (!trimmed) return '';
  const isWin = trimmed.includes('\\') && !trimmed.includes('/');
  const clean = trimmed.replace(/[/\\]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  if (idx < 0) return '';
  if (idx === 0) return isWin ? '\\' : '/';
  const parent = clean.slice(0, idx);
  if (/^[a-zA-Z]:$/.test(parent)) return `${parent}${isWin ? '\\' : '/'}`;
  return parent;
}

export interface ExportBatchGroup {
  key: string;
  module: ExportModuleKind | null;
  folderLabel: string;
  folderPath: string;
  items: ExportRecord[];
  diskBytes: number;
  pickedCount: number;
  missingCount: number;
}

export function groupExportsByBatch(
  records: ExportRecord[],
  enabled: boolean
): ExportBatchGroup[] {
  if (!enabled) {
    let diskBytes = 0;
    let pickedCount = 0;
    let missingCount = 0;
    for (const rec of records) {
      if (rec.existsOnDisk === false) missingCount += 1;
      else if (Number.isFinite(rec.fileSizeBytes) && rec.fileSizeBytes > 0) {
        diskBytes += rec.fileSizeBytes;
      }
      if (normalizeExportReviewStatus(rec.reviewStatus) === 'picked') pickedCount += 1;
    }
    return [
      {
        key: '__ALL__',
        module: null,
        folderLabel: '全部成片',
        folderPath: records[0] ? parentDirOfPath(records[0].path) : '',
        items: records,
        diskBytes,
        pickedCount,
        missingCount
      }
    ];
  }

  const map = new Map<string, ExportBatchGroup>();
  for (const rec of records) {
    const mod = inferExportRecordModule(rec);
    const batch = getExportRecordBatchFolderLabel(rec.path);
    const folderLabel = batch || '单条直出';
    const key = `${mod}::${folderLabel}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        module: mod,
        folderLabel,
        folderPath: parentDirOfPath(rec.path),
        items: [],
        diskBytes: 0,
        pickedCount: 0,
        missingCount: 0
      };
      map.set(key, group);
    }
    group.items.push(rec);
    if (rec.existsOnDisk === false) {
      group.missingCount += 1;
    } else if (Number.isFinite(rec.fileSizeBytes) && rec.fileSizeBytes > 0) {
      group.diskBytes += rec.fileSizeBytes;
    }
    if (normalizeExportReviewStatus(rec.reviewStatus) === 'picked') {
      group.pickedCount += 1;
    }
  }
  return Array.from(map.values());
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 999_950) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

export function formatUSDCompact(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.000';
  if (usd < 0.0005) return '<$0.001';
  return `$${usd.toFixed(3)}`;
}
