import { router } from 'expo-router';
import { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { LoadingState } from '@/components/loading-state';
import { QuickActionCard } from '@/components/quick-action-card';
import { ScreenHeader } from '@/components/screen-header';
import { SectionHeader } from '@/components/section-header';
import { StatCard } from '@/components/stat-card';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useAdminOverview } from '@/hooks/use-admin';
import { useTrackEngineJob } from '@/hooks/use-applications';
import { useAuth } from '@/hooks/use-auth';
import { useUserDashboardSummary } from '@/hooks/use-dashboard';
import { useReminderMutations } from '@/hooks/use-reminders';
import { useSavedJobs } from '@/hooks/use-saved-jobs';
import { useTheme } from '@/hooks/use-theme';
import { formatDate, formatPercent } from '@/utils/format';

export default function HomeScreen() {
  const { isAdmin } = useAuth();
  return isAdmin ? <AdminHomeView /> : <UserHomeView />;
}

function AdminHomeView() {
  const theme = useTheme();
  const { user } = useAuth();
  const overview = useAdminOverview();

  if (overview.isLoading) {
    return <LoadingState label="Loading admin console…" />;
  }
  if (overview.isError) {
    return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  }

  const data = overview.data;

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScreenHeader
          title="Admin Console"
          subtitle={user?.name ? `Signed in as ${user.name}` : 'Global catalog & users'}
        />

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              refreshing={overview.isRefetching}
              onRefresh={() => void overview.refetch()}
              tintColor={theme.tint}
            />
          }>
          <View style={styles.statsGrid}>
            <StatCard label="Total Users" value={data?.totalUsers ?? data?.users ?? 0} />
            <StatCard label="Global Jobs" value={data?.globalJobs ?? data?.adminCreatedJobs ?? 0} />
            <StatCard label="User Private Jobs" value={data?.privateJobs ?? data?.userCreatedJobs ?? 0} />
            <StatCard label="Discovery Runs" value={data?.discoveryRuns ?? 0} />
          </View>

          <SectionHeader title="Admin Workspace" />
          <View style={styles.quickGrid}>
            <QuickActionCard
              label="System Catalog"
              hint="Global & indexed jobs"
              icon="◈"
              tone="blue"
              onPress={() => router.navigate('/admin-jobs')}
            />
            <QuickActionCard
              label="Add Global Job"
              hint="Publish to all users"
              icon="+"
              tone="purple"
              onPress={() => router.push('/admin/add-job')}
            />
            <QuickActionCard
              label="Users & Access"
              hint={`${data?.blockedUsers ?? 0} blocked accounts`}
              icon="◎"
              tone="orange"
              onPress={() => router.navigate('/admin-users')}
            />
            <QuickActionCard
              label="Job Discovery"
              hint={`${data?.sources ?? 0} sources · ${data?.companies ?? 0} companies`}
              icon="✦"
              tone="green"
              onPress={() => router.push('/sources')}
            />
            <QuickActionCard
              label="Companies"
              hint="Manage catalog orgs"
              icon="▥"
              tone="pink"
              onPress={() => router.push('/companies')}
            />
            <QuickActionCard
              label="Email Import"
              hint="Publish via Gmail"
              icon="◈"
              tone="blue"
              onPress={() => router.push('/account/gmail')}
            />
          </View>

          {data?.jobSourceDistribution && data.jobSourceDistribution.length > 0 ? (
            <Card style={styles.card}>
              <SectionHeader title="Catalog Source Mix" />
              {data.jobSourceDistribution.map((src) => (
                <View key={src.name} style={styles.metricRow}>
                  <ThemedText type="small">{src.name}</ThemedText>
                  <ThemedText type="smallBold" themeColor="tint">
                    {src.count}
                  </ThemedText>
                </View>
              ))}
            </Card>
          ) : null}

          <Card style={styles.card}>
            <SectionHeader title="Recent System Activity" />
            {data?.recentActivities && data.recentActivities.length > 0 ? (
              data.recentActivities.slice(0, 6).map((act) => (
                <View key={act.id} style={[styles.activityItem, { borderTopColor: theme.border }]}>
                  <ThemedText type="smallBold">{act.title}</ThemedText>
                  {act.detail ? (
                    <ThemedText type="caption" themeColor="textSecondary">
                      {act.detail}
                    </ThemedText>
                  ) : null}
                  <ThemedText type="caption" themeColor="textSecondary">
                    {formatDate(act.createdAt)}
                  </ThemedText>
                </View>
              ))
            ) : (
              <ThemedText type="small" themeColor="textSecondary">
                No recent activity recorded.
              </ThemedText>
            )}
          </Card>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

function UserHomeView() {
  const theme = useTheme();
  const { user } = useAuth();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const summaryQ = useUserDashboardSummary();
  const { isSaved, toggleSaved } = useSavedJobs();
  const trackJob = useTrackEngineJob();
  const reminderMutations = useReminderMutations();

  const onRefresh = () => {
    setNowMs(Date.now());
    void summaryQ.refetch();
  };

  if (summaryQ.isLoading) {
    return <LoadingState label="Loading your workspace…" />;
  }
  if (summaryQ.isError) {
    return <ErrorState error={summaryQ.error} onRetry={() => void summaryQ.refetch()} />;
  }

  const s = summaryQ.data;
  const p = s?.pipeline ?? {
    interested: 0,
    applied: 0,
    interview: 0,
    assessment: 0,
    offer: 0,
    rejected: 0,
    withdrawn: 0,
  };
  const totalTracked =
    p.interested + p.applied + p.interview + p.assessment + p.offer + p.rejected + p.withdrawn;
  const dueReminders = [...(s?.overdueReminders ?? []), ...(s?.upcomingReminders ?? [])].slice(0, 4);

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScreenHeader
          title="Personal Workspace"
          subtitle={user?.name ? `Welcome back, ${user.name}` : 'Your personal pipeline'}
        />

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              refreshing={summaryQ.isRefetching}
              onRefresh={onRefresh}
              tintColor={theme.tint}
            />
          }>
          <View style={styles.statsGrid}>
            <StatCard label="Visible Jobs" value={s?.totalVisibleJobs ?? 0} />
            <StatCard label="My Tracked" value={totalTracked} />
            <StatCard label="Saved Bookmarks" value={s?.bookmarkedCount ?? 0} />
            <StatCard label="Upcoming Reminders" value={(s?.upcomingReminders.length ?? 0) + (s?.overdueReminders.length ?? 0)} />
          </View>

          <SectionHeader title="Quick Actions" />
          <View style={styles.quickGrid}>
            <QuickActionCard
              label="Matched Jobs"
              hint="Global + private feed"
              icon="◈"
              tone="blue"
              onPress={() => router.navigate('/jobs')}
            />
            <QuickActionCard
              label="Saved Jobs"
              hint={`${s?.bookmarkedCount ?? 0} bookmarked`}
              icon="★"
              tone="orange"
              onPress={() => router.push('/saved-jobs')}
            />
            <QuickActionCard
              label="Reminders"
              hint="Follow-ups & deadlines"
              icon="◔"
              tone="pink"
              onPress={() => router.push('/reminders')}
            />
            <QuickActionCard
              label="+ Add Job"
              hint="Manual or custom"
              icon="+"
              tone="green"
              onPress={() => router.push('/application/add')}
            />
            <QuickActionCard
              label="My Resumes"
              hint="Upload & tailor"
              icon="↗"
              tone="purple"
              onPress={() => router.push('/resumes')}
            />
            <QuickActionCard
              label="Analytics"
              hint="Rates & funnel"
              icon="◒"
              tone="blue"
              onPress={() => router.navigate('/analytics')}
            />
            <QuickActionCard
              label="Gmail Sync"
              hint="Scan job emails"
              icon="◇"
              tone="blue"
              onPress={() => router.push('/account/gmail')}
            />
          </View>

          <Card style={styles.card}>
            <SectionHeader title="Pipeline Breakdown" actionLabel="Tracker" onActionPress={() => router.navigate('/applications')} />
            <View style={styles.pipelineGrid}>
              {[
                ['Interested', p.interested],
                ['Applied', p.applied],
                ['Interview', p.interview],
                ['Assessment', p.assessment],
                ['Offer', p.offer],
                ['Rejected', p.rejected],
              ].map(([label, count]) => (
                <View key={String(label)} style={[styles.pipelinePill, { backgroundColor: theme.backgroundSelected }]}>
                  <ThemedText type="smallBold" themeColor="tint">
                    {count}
                  </ThemedText>
                  <ThemedText type="caption" themeColor="textSecondary">
                    {label}
                  </ThemedText>
                </View>
              ))}
            </View>
          </Card>

          <Card style={styles.card}>
            <SectionHeader title="Reminders Due Soon" actionLabel="Manage" onActionPress={() => router.push('/reminders')} />
            {dueReminders.length > 0 ? (
              dueReminders.map((rem) => {
                const isOverdue = new Date(rem.dueAt).getTime() < nowMs && !rem.completed;
                return (
                  <View key={rem.id} style={[styles.reminderRow, { borderTopColor: theme.border }]}>
                    <View style={{ flex: 1 }}>
                      <ThemedText type="smallBold">{rem.title}</ThemedText>
                      <ThemedText type="caption" style={{ color: isOverdue ? theme.danger : theme.textSecondary }}>
                        {isOverdue ? 'Overdue · ' : ''}
                        Due {formatDate(rem.dueAt)}
                      </ThemedText>
                    </View>
                    <Button
                      label="Done"
                      size="sm"
                      variant="secondary"
                      onPress={() => void reminderMutations.update.mutateAsync({ id: rem.id, input: { completed: true } })}
                    />
                  </View>
                );
              })
            ) : (
              <ThemedText type="small" themeColor="textSecondary">
                No upcoming reminders. Schedule follow-ups in Reminders.
              </ThemedText>
            )}
          </Card>

          <SectionHeader title="Recent Visible Jobs" actionLabel="Browse all" onActionPress={() => router.navigate('/jobs')} />
          {s?.recentVisibleJobs && s.recentVisibleJobs.length > 0 ? (
            s.recentVisibleJobs.slice(0, 5).map((job) => {
              const saved = isSaved(job.id, job.isBookmarked);
              const isGlobal = job.visibility === 'GLOBAL';
              return (
                <Card key={job.id} style={styles.card}>
                  <View style={styles.jobHeader}>
                    <View style={{ flex: 1 }}>
                      <ThemedText type="headline" numberOfLines={2}>
                        {job.title}
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {job.company}
                        {job.location ? ` · ${job.location}` : ''}
                      </ThemedText>
                    </View>
                    {job.matchScore !== null ? (
                      <View style={[styles.badge, { backgroundColor: theme.tint }]}>
                        <ThemedText type="caption" style={{ color: '#fff', fontWeight: '700' }}>
                          {formatPercent(job.matchScore)}
                        </ThemedText>
                      </View>
                    ) : null}
                  </View>

                  <ThemedText type="caption" themeColor="textSecondary">
                    {isGlobal ? 'Global Job' : 'Personal Job'} · {job.sourceName}
                  </ThemedText>

                  <View style={styles.jobActions}>
                    <Button
                      label="Open"
                      size="sm"
                      variant="secondary"
                      onPress={() => router.push({ pathname: '/job/[id]', params: { id: String(job.id) } })}
                    />
                    <Button
                      label={saved ? 'Saved ★' : 'Save ☆'}
                      size="sm"
                      variant="ghost"
                      onPress={() => void toggleSaved({ id: job.id, isBookmarked: saved })}
                    />
                    <Button
                      label="Track"
                      size="sm"
                      loading={trackJob.isPending}
                      onPress={() => void trackJob.mutateAsync({ jobId: job.id, input: { status: 'Interested' } })}
                    />
                  </View>
                </Card>
              );
            })
          ) : (
            <EmptyState
              title="No visible jobs yet"
              subtitle="Check back for global admin postings, sync Gmail, or add a job manually."
              actionLabel="+ Add Job"
              onActionPress={() => router.push('/application/add')}
            />
          )}
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safeArea: { flex: 1 },
  scrollContent: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.five, gap: Spacing.three },
  statsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  quickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  card: { gap: Spacing.two },
  metricRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  activityItem: { paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth, gap: 2 },
  pipelineGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  pipelinePill: { borderRadius: Radius.md, paddingHorizontal: 12, paddingVertical: 8, minWidth: 92, alignItems: 'center' },
  reminderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingTop: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  jobHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: Spacing.two },
  badge: { borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  jobActions: { flexDirection: 'row', gap: Spacing.two, flexWrap: 'wrap' },
});
