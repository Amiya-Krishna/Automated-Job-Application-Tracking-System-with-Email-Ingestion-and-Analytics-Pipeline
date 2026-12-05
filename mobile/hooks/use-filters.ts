import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from '@/hooks/use-auth';
import { createSavedFilter, deleteSavedFilter, listSavedFilters } from '@/services/filters';
import type { EngineJobsListParams } from '@/types/jobs';

export function useSavedFilters() {
  const { status, isAdmin, can } = useAuth();

  return useQuery({
    queryKey: ['filters'],
    queryFn: listSavedFilters,
    enabled: status === 'authenticated' && !isAdmin && can('matchedJobs'),
  });
}

export function useSavedFilterMutations() {
  const qc = useQueryClient();

  const create = useMutation({
    mutationFn: ({ name, filters }: { name: string; filters: Partial<EngineJobsListParams> }) =>
      createSavedFilter(name, filters),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['filters'] }),
  });

  const remove = useMutation({
    mutationFn: (id: number) => deleteSavedFilter(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['filters'] }),
  });

  return { create, remove };
}
