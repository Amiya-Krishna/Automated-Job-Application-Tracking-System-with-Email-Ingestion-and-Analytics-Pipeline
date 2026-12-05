import { api } from '@/services/api';

export type ReminderFilter = 'all' | 'upcoming' | 'overdue' | 'completed';

export interface JobReminder {
  id: number;
  jobId: number | null;
  trackedJobId: number | null;
  title: string;
  type: string;
  dueAt: string;
  completed: boolean;
  completedAt?: string | null;
  notes: string | null;
  createdAt: string;
  job?: { id: number; title: string } | null;
  trackedJob?: { id: number; company: string; role: string } | null;
}

export interface RemindersResponse {
  data: JobReminder[];
  meta: {
    upcoming: number;
    overdue: number;
    completed: number;
  };
}

export interface CreateReminderInput {
  title: string;
  type: string;
  dueAt: string;
  jobId?: number | null;
  trackedJobId?: number | null;
  notes?: string | null;
}

export interface UpdateReminderInput {
  completed?: boolean;
  title?: string;
  type?: string;
  dueAt?: string;
  notes?: string | null;
}

export async function listReminders(params?: {
  filter?: ReminderFilter;
  jobId?: number;
  trackedJobId?: number;
}): Promise<RemindersResponse> {
  const { data } = await api.get<RemindersResponse>('/reminders', { params });
  return data;
}

export async function createReminder(input: CreateReminderInput): Promise<JobReminder> {
  const { data } = await api.post<{ data: JobReminder }>('/reminders', input);
  return data.data;
}

export async function updateReminder(id: number, input: UpdateReminderInput): Promise<JobReminder> {
  const { data } = await api.patch<{ data: JobReminder }>(`/reminders/${id}`, input);
  return data.data;
}

export async function deleteReminder(id: number): Promise<void> {
  await api.delete(`/reminders/${id}`);
}
