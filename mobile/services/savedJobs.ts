import AsyncStorage from '@react-native-async-storage/async-storage';

import { api } from '@/services/api';
import type { EngineJob } from '@/types/jobs';

const LEGACY_SAVED_KEY = '@tracktrail/saved_jobs';
let legacyCleared = false;

async function clearLegacyLocalSavedJobs() {
  if (legacyCleared) return;
  legacyCleared = true;
  try {
    await AsyncStorage.removeItem(LEGACY_SAVED_KEY);
  } catch {
    // Non-fatal cleanup for stale pre-bookmark local storage.
  }
}

export interface BookmarkRecord extends EngineJob {
  bookmarkId?: number;
  jobId: number;
  savedAt?: string;
}

function normalizeBookmark(row: Record<string, unknown>): BookmarkRecord {
  const jobId = Number(row.jobId ?? row.id);
  const companyName =
    typeof row.company_name === 'string'
      ? row.company_name
      : typeof row.company === 'string'
        ? row.company
        : (row.companies as { name?: string } | null | undefined)?.name ?? 'Unknown Company';

  return {
    ...(row as unknown as EngineJob),
    id: jobId,
    jobId,
    bookmarkId: row.bookmarkId != null ? Number(row.bookmarkId) : undefined,
    savedAt: typeof row.savedAt === 'string' ? row.savedAt : undefined,
    companies: { name: companyName },
    isBookmarked: true,
  };
}

/**
 * GET /api/bookmarks — backend single source of truth for user-saved jobs.
 * Shared with Web Saved Jobs across devices.
 */
export async function getSavedJobs(): Promise<BookmarkRecord[]> {
  void clearLegacyLocalSavedJobs();
  const { data } = await api.get<{ data: Record<string, unknown>[] }>('/bookmarks');
  const rows = Array.isArray(data?.data) ? data.data : [];
  return rows.map(normalizeBookmark);
}

/** POST /api/bookmarks/:jobId */
export async function saveJob(jobOrId: EngineJob | number): Promise<void> {
  const jobId = typeof jobOrId === 'number' ? jobOrId : jobOrId.id;
  await api.post(`/bookmarks/${jobId}`);
}

/** DELETE /api/bookmarks/:jobId */
export async function unsaveJob(jobId: number): Promise<void> {
  await api.delete(`/bookmarks/${jobId}`);
}
