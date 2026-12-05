import { api } from '@/services/api';

export type NoteCategory = 'general' | 'prep' | 'interview' | 'follow_up' | 'salary';

export interface JobNote {
  id: number;
  jobId: number | null;
  trackedJobId: number | null;
  category: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  job?: { id: number; title: string } | null;
  trackedJob?: { id: number; company: string; role: string } | null;
}

export interface CreateNoteInput {
  jobId?: number | null;
  trackedJobId?: number | null;
  category?: string;
  content: string;
}

export interface UpdateNoteInput {
  category?: string;
  content?: string;
}

export async function listNotes(params?: { jobId?: number; trackedJobId?: number }): Promise<JobNote[]> {
  const { data } = await api.get<{ data: JobNote[] }>('/notes', { params });
  return data.data;
}

export async function createNote(input: CreateNoteInput): Promise<JobNote> {
  const { data } = await api.post<{ data: JobNote }>('/notes', input);
  return data.data;
}

export async function updateNote(id: number, input: UpdateNoteInput): Promise<JobNote> {
  const { data } = await api.patch<{ data: JobNote }>(`/notes/${id}`, input);
  return data.data;
}

export async function deleteNote(id: number): Promise<void> {
  await api.delete(`/notes/${id}`);
}
