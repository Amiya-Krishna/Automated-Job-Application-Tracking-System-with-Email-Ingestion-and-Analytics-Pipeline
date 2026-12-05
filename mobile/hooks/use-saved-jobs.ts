import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { useAuth } from '@/hooks/use-auth';
import { getSavedJobs, saveJob, unsaveJob } from '@/services/savedJobs';
import type { EngineJob } from '@/types/jobs';

/**
 * Server-backed Bookmarks (Saved Jobs) via /api/bookmarks.
 * Shared across Web & Mobile for regular User accounts; disabled for Admins
 * since bookmarks are a candidate-only feature on the backend (403).
 */
export function useSavedJobs() {
  const { status, isAdmin, can } = useAuth();
  const qc = useQueryClient();
  const enabled = status === 'authenticated' && !isAdmin && can('bookmarks');

  const query = useQuery({
    queryKey: ['bookmarks'],
    queryFn: getSavedJobs,
    enabled,
  });

  const invalidate = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ['bookmarks'] });
    void qc.invalidateQueries({ queryKey: ['jobs'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  }, [qc]);

  const toggleMutation = useMutation({
    mutationFn: async ({ job, currentlySaved }: { job: EngineJob | number; currentlySaved: boolean }) => {
      const id = typeof job === 'number' ? job : job.id;
      if (currentlySaved) {
        await unsaveJob(id);
      } else {
        await saveJob(job);
      }
      return { id, nextSaved: !currentlySaved };
    },
    onSuccess: invalidate,
  });

  const jobs = useMemo(() => query.data ?? [], [query.data]);
  const savedIds = useMemo(() => new Set(jobs.map((j) => Number(j.id))), [jobs]);

  const isSaved = useCallback(
    (jobId: number, serverFlag?: boolean) => {
      if (savedIds.has(Number(jobId))) return true;
      return Boolean(serverFlag && query.isLoading);
    },
    [savedIds, query.isLoading],
  );

  const toggleSaved = useCallback(
    async (job: EngineJob | (Partial<EngineJob> & { id: number; isBookmarked?: boolean })) => {
      if (!enabled) return;
      const currentlySaved = savedIds.has(Number(job.id)) || Boolean(job.isBookmarked);
      await toggleMutation.mutateAsync({ job: job as EngineJob, currentlySaved });
    },
    [enabled, savedIds, toggleMutation],
  );

  return {
    jobs,
    isLoading: enabled ? query.isLoading : false,
    isError: query.isError,
    error: query.error,
    isPending: toggleMutation.isPending,
    refetch: query.refetch,
    isSaved,
    toggleSaved,
  };
}
