import { api } from '@/services/api';
import type { EngineJobsListParams } from '@/types/jobs';

export interface SavedFilterPreset {
  id: number;
  name: string;
  filters: Partial<EngineJobsListParams>;
  createdAt: string;
}

export async function listSavedFilters(): Promise<SavedFilterPreset[]> {
  const { data } = await api.get<{ data: SavedFilterPreset[] }>('/filters');
  return data.data;
}

export async function createSavedFilter(name: string, filters: Partial<EngineJobsListParams>): Promise<SavedFilterPreset> {
  const { data } = await api.post<{ data: SavedFilterPreset }>('/filters', { name, filters });
  return data.data;
}

export async function deleteSavedFilter(id: number): Promise<void> {
  await api.delete(`/filters/${id}`);
}
