import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { ErrorState } from '@/components/error-state';
import { LoadingState } from '@/components/loading-state';
import { SectionHeader } from '@/components/section-header';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useCreateApplication } from '@/hooks/use-applications';
import { useAuth } from '@/hooks/use-auth';
import {
  useConnectGmail,
  useDisconnectGmail,
  useGmailOpportunities,
  useGmailOpportunityActions,
  useSyncGmail,
} from '@/hooks/use-gmail';
import { useGmailStatus } from '@/hooks/use-gmail-status';
import { useTheme } from '@/hooks/use-theme';
import { importGmailJob } from '@/services/gmail';
import type { GmailOpportunity, GmailScanResult, GmailSyncStats } from '@/types/gmail';
import { ApiError } from '@/types/api';
import { parseJobEmail } from '@/utils/email-parser';

function formatDeadline(value?: string | null): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export default function GmailIntegrationScreen() {
  const theme = useTheme();
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const gmail = useGmailStatus();
  const connected = Boolean(gmail.data?.connected);

  const connectGmail = useConnectGmail();
  const disconnectGmailMutation = useDisconnectGmail();
  const syncGmail = useSyncGmail();
  const persistedOppsQ = useGmailOpportunities(connected);
  const oppActions = useGmailOpportunityActions();
  const createApplication = useCreateApplication();

  const [scanResults, setScanResults] = useState<GmailScanResult[] | null>(null);
  const [syncStats, setSyncStats] = useState<GmailSyncStats | null>(null);
  const [syncBanner, setSyncBanner] = useState<string | null>(null);
  const [addingId, setAddingId] = useState<string | null>(null);
  const [addedResult, setAddedResult] = useState<{
    id: number;
    company: string;
    role: string;
    duplicate: boolean;
  } | null>(null);

  const opportunities: GmailOpportunity[] = persistedOppsQ.data ?? [];

  const handleConnectGmail = () => {
    connectGmail.mutate(undefined, {
      onSuccess: (outcome) => {
        if (outcome === 'connected') {
          Alert.alert('Gmail connected');
        } else if (outcome === 'no_refresh_token') {
          Alert.alert(
            "Couldn't finish connecting",
            "Google didn't return a fresh permission grant. Remove this app's access at myaccount.google.com/permissions and try again.",
          );
        } else if (outcome === 'error') {
          Alert.alert("Couldn't connect Gmail", 'Please try again.');
        }
      },
      onError: (err) => {
        Alert.alert("Couldn't connect Gmail", err instanceof ApiError ? err.message : 'Please try again.');
      },
    });
  };

  const handleDisconnectGmail = () => {
    Alert.alert('Disconnect Gmail?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Disconnect',
        style: 'destructive',
        onPress: () => {
          setScanResults(null);
          setSyncStats(null);
          setSyncBanner(null);
          disconnectGmailMutation.mutate(undefined, {
            onError: (err) =>
              Alert.alert('Failed to disconnect', err instanceof ApiError ? err.message : 'Please try again.'),
          });
        },
      },
    ]);
  };

  const handleSyncGmail = (forceRescan = false) => {
    setAddedResult(null);
    syncGmail.mutate(
      { days: 30, forceRescan },
      {
        onSuccess: (resp) => {
          const updates = resp.applicationUpdates || resp.messages || [];
          const parsed = updates.map((msg) => {
            const fallback = parseJobEmail(`${msg.subject}\n${msg.snippet}`);
            return {
              ...msg,
              parsed: {
                ...fallback,
                company: msg.company?.trim() || fallback.company,
                role: msg.role?.trim() || fallback.role,
                status: msg.status?.trim() || fallback.status,
              },
            };
          });
          setScanResults(parsed);
          setSyncStats(resp.stats || null);
          setSyncBanner(resp.message || null);
          void persistedOppsQ.refetch();
          if (resp.status === 'EMPTY_MAILBOX_WINDOW') {
            Alert.alert('No matching emails found', resp.message);
          }
        },
        onError: (err) => Alert.alert('Sync failed', err instanceof ApiError ? err.message : 'Please try again.'),
      },
    );
  };

  const handleAddToPipeline = async (item: GmailScanResult) => {
    setAddingId(item.id);
    if (isAdmin) {
      try {
        const imported = (await importGmailJob({
          company: item.parsed.company || 'Unknown company',
          role: item.parsed.role || 'Unknown role',
          status: item.parsed.status,
          interviewDate: item.parsed.interviewDate || null,
          sourceUrl: item.applyUrl || item.originalUrl || null,
          notes: `Imported from Gmail: "${item.subject}"`,
        })) as { data?: { id?: number; duplicate?: boolean } };
        setScanResults((prev) => prev?.filter((r) => r.id !== item.id) ?? null);
        setAddedResult({
          id: Number(imported?.data?.id ?? 0),
          company: item.parsed.company || 'Unknown company',
          role: item.parsed.role || 'Unknown role',
          duplicate: Boolean(imported?.data?.duplicate),
        });
        void queryClient.invalidateQueries({ queryKey: ['admin', 'jobs'] });
        void queryClient.invalidateQueries({ queryKey: ['admin', 'overview'] });
      } catch (err) {
        Alert.alert('Failed to publish', err instanceof ApiError ? err.message : 'Please try again.');
      } finally {
        setAddingId(null);
      }
      return;
    }

    createApplication.mutate(
      {
        company: item.parsed.company || 'Unknown company',
        role: item.parsed.role || 'Unknown role',
        status: item.parsed.status,
        interviewDate: item.parsed.interviewDate || null,
        notes: `From email: "${item.subject}"`,
        sourceName: 'gmail',
        sourceUrl: item.applyUrl || item.originalUrl || null,
        externalJobId: item.id,
      },
      {
        onSuccess: (result) => {
          setScanResults((prev) => prev?.filter((r) => r.id !== item.id) ?? null);
          setAddedResult({ id: result.id, company: result.company, role: result.role, duplicate: result.duplicate });
        },
        onError: (err) => Alert.alert('Failed to save', err instanceof ApiError ? err.message : 'Please try again.'),
        onSettled: () => setAddingId(null),
      },
    );
  };

  if (gmail.isLoading) {
    return <LoadingState label="Loading Gmail integration…" />;
  }
  if (gmail.isError) {
    return <ErrorState error={gmail.error} onRetry={gmail.refetch} />;
  }

  const effectiveStats = syncStats || gmail.data?.lastSyncStats || null;

  return (
    <ScrollView
      contentContainerStyle={styles.scrollContent}
      refreshControl={
        <RefreshControl
          refreshing={gmail.isRefetching || persistedOppsQ.isRefetching}
          onRefresh={() => {
            void gmail.refetch();
            if (connected) void persistedOppsQ.refetch();
          }}
          tintColor={theme.tint}
        />
      }>
      <ThemedView style={styles.section}>
        <ThemedView type="backgroundElement" style={styles.statusCard}>
          <ThemedView style={styles.statusRow}>
            <ThemedView style={[styles.statusDot, { backgroundColor: connected ? theme.tint : theme.border }]} />
            <ThemedText type="smallBold" themeColor={connected ? 'tint' : 'textSecondary'}>
              {connected ? 'Connected' : 'Not connected'}
            </ThemedText>
          </ThemedView>
          <ThemedText type="small" themeColor="textSecondary">
            {isAdmin
              ? 'Scan your inbox for job postings, alerts, and status updates across the last 30 days.'
              : 'Discover job & internship opportunities from LinkedIn, Indeed, Unstop, Internshala, recruiters, and placement cells alongside interview & assessment updates.'}
          </ThemedText>

          {connected ? (
            <>
              <ThemedView style={styles.buttonRow}>
                <Pressable
                  accessibilityRole="button"
                  disabled={syncGmail.isPending}
                  onPress={() => handleSyncGmail(false)}
                  style={[styles.secondaryButton, { borderColor: theme.tint, opacity: syncGmail.isPending ? 0.7 : 1 }]}>
                  {syncGmail.isPending ? (
                    <ActivityIndicator color={theme.tint} />
                  ) : (
                    <ThemedText type="smallBold" themeColor="tint">Scan inbox</ThemedText>
                  )}
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={syncGmail.isPending}
                  onPress={() => handleSyncGmail(true)}
                  style={[styles.secondaryButton, { borderColor: theme.border, opacity: syncGmail.isPending ? 0.7 : 1 }]}>
                  <ThemedText type="smallBold">Rescan 30d</ThemedText>
                </Pressable>
              </ThemedView>
              <Pressable
                accessibilityRole="button"
                disabled={disconnectGmailMutation.isPending}
                onPress={handleDisconnectGmail}
                style={[styles.secondaryButton, { borderColor: theme.border, opacity: disconnectGmailMutation.isPending ? 0.7 : 1 }]}>
                <ThemedText type="smallBold" themeColor="danger">
                  Disconnect
                </ThemedText>
              </Pressable>
            </>
          ) : (
            <Pressable
              accessibilityRole="button"
              disabled={connectGmail.isPending}
              onPress={handleConnectGmail}
              style={[styles.primaryButton, { backgroundColor: theme.tint, opacity: connectGmail.isPending ? 0.7 : 1 }]}>
              {connectGmail.isPending ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <ThemedText type="smallBold" style={styles.primaryButtonText}>
                  Connect Gmail
                </ThemedText>
              )}
            </Pressable>
          )}

          {syncBanner || effectiveStats ? (
            <ThemedView style={styles.statsBox}>
              {syncBanner ? <ThemedText type="caption">{syncBanner}</ThemedText> : null}
              {effectiveStats ? (
                <ThemedText type="caption" themeColor="textSecondary">
                  Scanned {effectiveStats.emailsScanned ?? effectiveStats.scanned ?? 0} · Relevant{' '}
                  {effectiveStats.relevantEmailsFound ?? effectiveStats.relevant ?? 0} · New opportunities{' '}
                  {effectiveStats.newOpportunitiesCount ?? 0} · Duplicates skipped{' '}
                  {effectiveStats.duplicatesSkipped ?? 0}
                </ThemedText>
              ) : null}
            </ThemedView>
          ) : null}
        </ThemedView>
      </ThemedView>

      {addedResult ? (
        <ThemedView style={styles.section}>
          <ThemedView type="backgroundElement" style={[styles.confirmationCard, { borderColor: theme.tint }]}>
            <ThemedText type="smallBold" themeColor="tint">
              {addedResult.duplicate ? 'Already in Applications' : '✓ Added to Applications'}
            </ThemedText>
            <ThemedText type="small">{addedResult.role}</ThemedText>
            <ThemedText type="small" themeColor="textSecondary">
              {addedResult.company}
            </ThemedText>
            <ThemedView style={styles.confirmationActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  const id = addedResult.id;
                  setAddedResult(null);
                  if (isAdmin) {
                    router.navigate('/admin-jobs');
                  } else {
                    router.push({ pathname: '/application/[id]', params: { id: String(id) } });
                  }
                }}
                style={[styles.primaryButton, styles.viewApplicationButton, { backgroundColor: theme.tint }]}>
                <ThemedText type="smallBold" style={styles.primaryButtonText}>
                  {isAdmin ? 'Open System Catalog' : 'View Application'}
                </ThemedText>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => setAddedResult(null)} style={styles.dismissButton}>
                <ThemedText type="small" themeColor="textSecondary">
                  Dismiss
                </ThemedText>
              </Pressable>
            </ThemedView>
          </ThemedView>
        </ThemedView>
      ) : null}

      {/* Discovered Opportunities */}
      {opportunities.length > 0 ? (
        <ThemedView style={styles.section}>
          <SectionHeader title={`Discovered Opportunities (${opportunities.length})`} />
          {opportunities.map((opp) => {
            const sub = [opp.location, opp.workArrangement, opp.employmentType]
              .filter((v, idx, arr) => v && arr.findIndex((x) => x?.toLowerCase() === v.toLowerCase()) === idx)
              .join(' · ');
            const extUrl = opp.applyUrl || opp.originalUrl;
            const deadline = formatDeadline(opp.applicationDeadline);
            return (
              <ThemedView key={opp.id} type="backgroundElement" style={styles.card}>
                <View style={styles.oppTopRow}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <ThemedText type="smallBold" numberOfLines={2}>
                      {opp.title}
                    </ThemedText>
                    <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                      {opp.company}
                    </ThemedText>
                    {sub ? (
                      <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                        {sub}
                      </ThemedText>
                    ) : null}
                  </View>
                  {opp.sourceName ? (
                    <ThemedText type="caption" themeColor="tint">
                      {opp.sourceName}
                    </ThemedText>
                  ) : null}
                </View>

                {opp.compensation ? (
                  <ThemedText type="caption" themeColor="tint">
                    {opp.compensation}
                  </ThemedText>
                ) : null}

                {opp.skills?.length ? (
                  <ThemedText type="caption" themeColor="textSecondary">
                    Skills: {opp.skills.slice(0, 3).join(' · ')}
                  </ThemedText>
                ) : null}

                {deadline ? (
                  <ThemedText type="caption" themeColor="textSecondary">
                    Application deadline: {deadline}
                  </ThemedText>
                ) : null}

                <View style={styles.oppActionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      router.push(`/job/${opp.engineJobId ? opp.engineJobId : `gmail-${opp.id}`}`)
                    }
                    style={[styles.smallBtn, { borderColor: theme.border }]}>
                    <ThemedText type="caption">View Job</ThemedText>
                  </Pressable>
                  {extUrl ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void WebBrowser.openBrowserAsync(extUrl)}
                      style={[styles.smallBtn, { backgroundColor: theme.tint, borderColor: theme.tint }]}>
                      <ThemedText type="caption" style={{ color: '#fff', fontWeight: '700' }}>
                        Apply Now ↗
                      </ThemedText>
                    </Pressable>
                  ) : null}
                  {opp.status === 'new' ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void oppActions.save.mutateAsync(opp.id)}
                      style={[styles.smallBtn, { borderColor: theme.border }]}>
                      <ThemedText type="caption">Save</ThemedText>
                    </Pressable>
                  ) : (
                    <ThemedText type="caption" themeColor="tint">
                      {opp.status === 'applied' ? 'Tracked' : 'Saved'}
                    </ThemedText>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void oppActions.dismiss.mutateAsync(opp.id)}
                    style={[styles.smallBtn, { borderColor: theme.border }]}>
                    <ThemedText type="caption" themeColor="danger">Dismiss</ThemedText>
                  </Pressable>
                </View>
              </ThemedView>
            );
          })}
        </ThemedView>
      ) : null}

      {scanResults && scanResults.length > 0 ? (
        <ThemedView style={styles.section}>
          <SectionHeader title={`Application Status Updates (${scanResults.length})`} />
          {scanResults.map((item) => (
            <ThemedView key={item.id} type="backgroundElement" style={styles.card}>
              <ThemedText type="smallBold" numberOfLines={1}>
                {item.subject || '(no subject)'}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
                {item.from}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                Detected: {item.parsed.company || '—'} · {item.parsed.role || '—'} · {item.parsed.status}
                {item.parsed.interviewDate ? ` · ${item.parsed.interviewDate}` : ''}
              </ThemedText>
              <Pressable
                accessibilityRole="button"
                disabled={addingId === item.id}
                onPress={() => handleAddToPipeline(item)}
                style={[
                  styles.primaryButton,
                  styles.addButton,
                  { backgroundColor: theme.tint, opacity: addingId === item.id ? 0.7 : 1 },
                ]}>
                {addingId === item.id ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <ThemedText type="smallBold" style={styles.primaryButtonText}>
                    {isAdmin ? 'Publish globally' : 'Add to pipeline'}
                  </ThemedText>
                )}
              </Pressable>
            </ThemedView>
          ))}
        </ThemedView>
      ) : connected && !syncGmail.isPending && scanResults?.length === 0 && opportunities.length === 0 ? (
        <ThemedView style={styles.section}>
          <ThemedView type="backgroundElement" style={styles.card}>
            <ThemedText type="small" themeColor="textSecondary">
              {syncBanner || 'No job opportunities or application updates found in the last 30 days.'}
            </ThemedText>
          </ThemedView>
        </ThemedView>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.four,
    paddingBottom: Spacing.six,
    gap: Spacing.four,
  },
  section: {
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  statusCard: {
    borderRadius: Spacing.three,
    padding: Spacing.four,
    gap: Spacing.three,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statsBox: {
    paddingTop: Spacing.one,
    gap: 4,
    backgroundColor: 'transparent',
  },
  card: {
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.half,
  },
  oppTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: Spacing.two,
  },
  oppActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: Spacing.one,
  },
  smallBtn: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingHorizontal: Spacing.two,
    paddingVertical: 6,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  primaryButton: {
    borderRadius: Spacing.two,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
  },
  primaryButtonText: {
    color: '#ffffff',
  },
  secondaryButton: {
    flex: 1,
    borderWidth: 1,
    borderRadius: Spacing.two,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
  },
  addButton: {
    marginTop: Spacing.one,
  },
  confirmationCard: {
    borderWidth: 1,
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.half,
  },
  confirmationActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    marginTop: Spacing.two,
    backgroundColor: 'transparent',
  },
  viewApplicationButton: {
    flex: 1,
    marginTop: 0,
  },
  dismissButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: Spacing.two,
  },
});
