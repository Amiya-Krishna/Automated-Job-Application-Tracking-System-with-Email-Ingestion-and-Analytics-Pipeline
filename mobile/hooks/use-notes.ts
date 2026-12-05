import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from '@/hooks/use-auth';
import {
  createNote,
  deleteNote,
  listNotes,
  updateNote,
  type CreateNoteInput,
  type UpdateNoteInput,
} from '@/services/notes';

export function useJobNotes(params?: { jobId?: number; trackedJobId?: number }) {
  const { status, isAdmin, can } = useAuth();
  const hasTarget = Boolean(params?.jobId || params?.trackedJobId);

  return useQuery({
    queryKey: ['notes', params?.jobId ?? null, params?.trackedJobId ?? null],
    queryFn: () => listNotes(params),
    enabled: status === 'authenticated' && !isAdmin && can('jobNotes') && hasTarget,
  });
}

export function useNoteMutations() {
  const qc = useQueryClient();

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['notes'] });
    void qc.invalidateQueries({ queryKey: ['jobs'] });
    void qc.invalidateQueries({ queryKey: ['applications'] });
  };

  const create = useMutation({
    mutationFn: (input: CreateNoteInput) => createNote(input),
    onSuccess: invalidate,
  });

  const update = useMutation({
    mutationFn: ({ id, input }: { id: number; input: UpdateNoteInput }) => updateNote(id, input),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: (id: number) => deleteNote(id),
    onSuccess: invalidate,
  });

  return { create, update, remove };
}
