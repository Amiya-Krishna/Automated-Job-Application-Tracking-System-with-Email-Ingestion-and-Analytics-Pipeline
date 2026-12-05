import { api } from '@/services/api';
import type { Capabilities } from '@/types/capabilities';

/**
 * Fetches authoritative role-based feature capabilities from the backend.
 * Callers keep safe fallback capabilities on transient network failures rather than
 * removing features when the server is temporarily unreachable.
 */
export async function getCapabilities(): Promise<Capabilities> {
  const { data } = await api.get<{ data: Capabilities }>('/auth/capabilities');
  return data.data;
}
