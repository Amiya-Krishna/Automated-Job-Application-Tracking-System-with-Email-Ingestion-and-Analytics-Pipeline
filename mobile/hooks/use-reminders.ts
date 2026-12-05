import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from '@/hooks/use-auth';
import {
  createReminder,
  deleteReminder,
  listReminders,
  updateReminder,
  type CreateReminderInput,
  type ReminderFilter,
  type UpdateReminderInput,
} from '@/services/reminders';

export function useReminders(params?: {
  filter?: ReminderFilter;
  jobId?: number;
  trackedJobId?: number;
}) {
  const { status, isAdmin, can } = useAuth();

  return useQuery({
    queryKey: ['reminders', params?.filter ?? 'all', params?.jobId ?? null, params?.trackedJobId ?? null],
    queryFn: () => listReminders(params),
    enabled: status === 'authenticated' && !isAdmin && can('reminders'),
  });
}

export function useReminderMutations() {
  const qc = useQueryClient();

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['reminders'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
    void qc.invalidateQueries({ queryKey: ['jobs'] });
    void qc.invalidateQueries({ queryKey: ['applications'] });
  };

  const create = useMutation({
    mutationFn: (input: CreateReminderInput) => createReminder(input),
    onSuccess: invalidate,
  });

  const update = useMutation({
    mutationFn: ({ id, input }: { id: number; input: UpdateReminderInput }) => updateReminder(id, input),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: (id: number) => deleteReminder(id),
    onSuccess: invalidate,
  });

  return { create, update, remove };
}
