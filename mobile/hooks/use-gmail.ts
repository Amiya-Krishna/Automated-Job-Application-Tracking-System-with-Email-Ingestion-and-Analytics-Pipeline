import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';

import { useAuth } from '@/hooks/use-auth';
import {
  disconnectGmail,
  dismissGmailOpportunity,
  getGmailAuthUrl,
  getGmailOpportunities,
  saveGmailOpportunity,
  scanGmailInbox,
  syncGmailInbox,
  trackGmailOpportunity,
} from '@/services/gmail';

export type GmailConnectOutcome =
  | 'connected'
  | 'no_refresh_token'
  | 'error'
  | 'cancelled';

export function useConnectGmail() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (): Promise<GmailConnectOutcome> => {
      const redirectUri = Linking.createURL('gmail-callback');
      const { url } = await getGmailAuthUrl(redirectUri);

      const result = await WebBrowser.openAuthSessionAsync(url, redirectUri);

      if (result.type !== 'success' || !result.url) {
        return 'cancelled';
      }

      const status = Linking.parse(result.url).queryParams?.gmail;
      if (status === 'connected' || status === 'no_refresh_token') {
        return status;
      }
      return 'error';
    },
    onSuccess: (outcome) => {
      if (outcome === 'connected') {
        return queryClient.invalidateQueries({ queryKey: ['gmail'] });
      }
    },
  });
}

export function useDisconnectGmail() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: disconnectGmail,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['gmail'] }),
  });
}

export function useScanGmail() {
  return useMutation({
    mutationFn: scanGmailInbox,
  });
}

export function useSyncGmail() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: syncGmailInbox,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['gmail'] });
    },
  });
}

export function useGmailOpportunities(connected: boolean) {
  const { status } = useAuth();
  return useQuery({
    queryKey: ['gmail', 'opportunities'],
    queryFn: () => getGmailOpportunities({ status: 'active' }),
    enabled: status === 'authenticated' && connected,
  });
}

export function useGmailOpportunityActions() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['gmail', 'opportunities'] });
    void queryClient.invalidateQueries({ queryKey: ['savedJobs'] });
    void queryClient.invalidateQueries({ queryKey: ['applications'] });
    void queryClient.invalidateQueries({ queryKey: ['jobHistory'] });
  };

  const save = useMutation({
    mutationFn: (id: number) => saveGmailOpportunity(id),
    onSuccess: invalidate,
  });

  const track = useMutation({
    mutationFn: ({ id, status }: { id: number; status?: string }) => trackGmailOpportunity(id, status),
    onSuccess: invalidate,
  });

  const dismiss = useMutation({
    mutationFn: (id: number) => dismissGmailOpportunity(id),
    onSuccess: invalidate,
  });

  return { save, track, dismiss };
}
