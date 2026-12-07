import { api } from '@/services/api';
import type { StructuredJobDetails } from '@/types/jobs';

export interface JobHistoryOwner {
  id: number;
  name: string | null;
  email: string;
  role?: string;
}

export interface JobHistoryItem {
  id: number;
  title: string;
  company: string;
  location: string | null;
  remoteType: string | null;
  workArrangement?: string | null;
  experienceLevel: string | null;
  jobType: string | null;
  employmentType?: string | null;
  salaryText: string | null;
  compensation?: string | null;
  skills?: string[];
  applicationDeadline?: string | null;
  structuredDetails?: StructuredJobDetails | null;
  visibility: 'GLOBAL' | 'PRIVATE' | string;
  createdByRole: 'ADMIN' | 'USER' | string | null;
  sourceType: string | null;
  sourceName: string | null;
  platform: string | null;
  sourceUrl: string | null;
  applyUrl?: string | null;
  status: string;
  createdAt: string;
  postedAt: string | null;
  deletedAt: string | null;
  deletionReason: string | null;
  isOwner: boolean;
  ownerLabel: string | null;
  owner: JobHistoryOwner | null;
  createdBy: JobHistoryOwner | null;
  canDelete: boolean;
  canRestore: boolean;
}

export interface JobHistoryMonthGroup {
  month: number;
  monthName: string;
  totalCount: number;
  jobs: JobHistoryItem[];
}

export interface JobHistoryYearGroup {
  year: number;
  totalCount: number;
  months: JobHistoryMonthGroup[];
}

export interface JobHistoryFacetYear {
  year: number;
  count: number;
  months: { month: number; monthName: string; count: number }[];
}

export interface JobHistoryStats {
  totalActiveJobs: number;
  totalGlobalJobs: number;
  totalPrivateJobs: number;
  jobsThisMonth: number;
  jobsThisYear: number;
  deletedJobsCount?: number;
}

export interface JobHistoryMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  sort: 'newest' | 'oldest';
  isAdmin: boolean;
  onlyDeleted: boolean;
}

export interface JobHistoryResponse {
  data: JobHistoryItem[];
  grouped: JobHistoryYearGroup[];
  facets: {
    years: JobHistoryFacetYear[];
    owners: JobHistoryOwner[];
  };
  stats: JobHistoryStats;
  meta: JobHistoryMeta;
}

export interface JobHistoryParams {
  search?: string;
  year?: number;
  month?: number;
  visibility?: 'GLOBAL' | 'PRIVATE' | '';
  sourceType?: 'MANUAL' | 'EMAIL' | 'BROWSER_EXTENSION' | 'DISCOVERY' | '';
  ownerId?: number;
  sort?: 'newest' | 'oldest';
  onlyDeleted?: boolean;
  page?: number;
  pageSize?: number;
}

/** GET /api/jobs/history — year/month-organized job history filtered strictly server-side. */
export async function getJobHistory(params: JobHistoryParams = {}): Promise<JobHistoryResponse> {
  const cleanParams: Record<string, string | number | boolean> = {};
  if (params.search && params.search.trim()) cleanParams.search = params.search.trim();
  if (params.year) cleanParams.year = params.year;
  if (params.month) cleanParams.month = params.month;
  if (params.visibility) cleanParams.visibility = params.visibility;
  if (params.sourceType) cleanParams.sourceType = params.sourceType;
  if (params.ownerId) cleanParams.ownerId = params.ownerId;
  if (params.sort) cleanParams.sort = params.sort;
  if (params.onlyDeleted) cleanParams.onlyDeleted = true;
  if (params.page) cleanParams.page = params.page;
  if (params.pageSize) cleanParams.pageSize = params.pageSize;

  const { data } = await api.get<JobHistoryResponse>('/jobs/history', { params: cleanParams });
  return data;
}

/** DELETE /api/jobs/history/:id — soft-delete with strict server-side RBAC + ownership checks. */
export async function deleteHistoryJob(
  id: number,
  reason?: string,
): Promise<{ message: string; data: { id: number; title: string; company: string; visibility: string; deletedAt: string; softDeleted: boolean } }> {
  const { data } = await api.delete(`/jobs/history/${id}`, {
    data: reason && reason.trim() ? { reason: reason.trim() } : undefined,
  });
  return data;
}

/** POST /api/jobs/history/:id/restore — Admin-only soft-delete recovery. */
export async function restoreHistoryJob(
  id: number,
): Promise<{ message: string; data: { id: number; title: string; restored: boolean } }> {
  const { data } = await api.post(`/jobs/history/${id}/restore`);
  return data;
}
