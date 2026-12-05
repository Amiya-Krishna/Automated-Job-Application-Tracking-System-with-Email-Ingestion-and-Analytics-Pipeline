import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from '@/hooks/use-auth';
import {
  deleteHistoryJob,
  getJobHistory,
  restoreHistoryJob,
  type JobHistoryParams,
} from '@/services/jobHistory';

export function useJobHistory(params: JobHistoryParams = {}) {
  const { status } = useAuth();

  return useQuery({
    queryKey: ['job-history', params],
    queryFn: () => getJobHistory(params),
    enabled: status === 'authenticated',
  });
}

function invalidateJobConsumers(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: ['job-history'] });
  void qc.invalidateQueries({ queryKey: ['jobs'] });
  void qc.invalidateQueries({ queryKey: ['admin', 'jobs'] });
  void qc.invalidateQueries({ queryKey: ['admin', 'overview'] });
  void qc.invalidateQueries({ queryKey: ['analytics'] });
  void qc.invalidateQueries({ queryKey: ['dashboard'] });
}

export function useDeleteHistoryJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: number; reason?: string }) => deleteHistoryJob(id, reason),
    onSuccess: () => {
      invalidateJobConsumers(qc);
    },
  });
}

export function useRestoreHistoryJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => restoreHistoryJob(id),
    onSuccess: () => {
      invalidateJobConsumers(qc);
    },
  });
}
