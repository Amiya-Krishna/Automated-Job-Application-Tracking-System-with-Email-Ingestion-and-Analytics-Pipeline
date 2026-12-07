import { api } from '@/services/api';
import type {
  GmailAuthUrl,
  GmailOpportunity,
  GmailScanMessage,
  GmailStatus,
  GmailSyncResponse,
  GmailSyncStats,
} from '@/types/gmail';

export async function getGmailStatus(): Promise<GmailStatus> {
  const { data } = await api.get<GmailStatus>('/gmail/status');
  return data;
}

export async function getGmailAuthUrl(redirectUri: string): Promise<GmailAuthUrl> {
  const { data } = await api.get<GmailAuthUrl>('/gmail/auth-url', {
    params: { source: 'mobile', redirectUri },
  });
  return data;
}

export async function disconnectGmail(): Promise<void> {
  await api.post('/gmail/disconnect');
}

export interface GmailScanDetailedResult {
  messages: GmailScanMessage[];
  opportunities?: GmailOpportunity[];
  applicationUpdates?: GmailScanMessage[];
  stats?: GmailSyncStats;
}

export async function scanGmailInbox(): Promise<GmailScanMessage[]> {
  const { data } = await api.get<{ messages: GmailScanMessage[] }>('/gmail/scan');
  return data.messages;
}

export async function scanGmailInboxDetailed(): Promise<GmailScanDetailedResult> {
  const { data } = await api.get<GmailScanDetailedResult>('/gmail/scan');
  return data;
}

export async function syncGmailInbox(options?: { days?: number; forceRescan?: boolean }): Promise<GmailSyncResponse> {
  const { data } = await api.post<GmailSyncResponse>('/gmail/sync', {
    days: options?.days ?? 30,
    forceRescan: Boolean(options?.forceRescan),
  });
  return data;
}

export async function getGmailOpportunities(params?: { status?: string; search?: string }): Promise<GmailOpportunity[]> {
  const { data } = await api.get<{ data: GmailOpportunity[] }>('/gmail/opportunities', { params });
  return Array.isArray(data?.data) ? data.data : [];
}

export async function getGmailOpportunity(id: number): Promise<GmailOpportunity> {
  const { data } = await api.get<{ data: GmailOpportunity }>(`/gmail/opportunities/${id}`);
  return data.data;
}

export async function saveGmailOpportunity(id: number): Promise<{ opportunity: GmailOpportunity; jobId: number }> {
  const { data } = await api.post<{ opportunity: GmailOpportunity; jobId: number }>(`/gmail/opportunities/${id}/save`);
  return data;
}

export async function trackGmailOpportunity(
  id: number,
  status = 'Interested',
): Promise<{ opportunity: GmailOpportunity; jobId: number }> {
  const { data } = await api.post<{ opportunity: GmailOpportunity; jobId: number }>(`/gmail/opportunities/${id}/track`, { status });
  return data;
}

export async function dismissGmailOpportunity(id: number): Promise<void> {
  await api.post(`/gmail/opportunities/${id}/dismiss`);
}

export async function importGmailJob(input: {
  company: string;
  role: string;
  status?: string;
  interviewDate?: string | null;
  notes?: string | null;
  sourceUrl?: string | null;
  applicationDate?: string | null;
}): Promise<unknown> {
  const { data } = await api.post('/gmail/import', input);
  return data;
}
