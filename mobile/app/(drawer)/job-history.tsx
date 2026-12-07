import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Card } from '@/components/card';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { FilterChips } from '@/components/filter-chips';
import { LoadingState } from '@/components/loading-state';
import { ScreenHeader } from '@/components/screen-header';
import { SearchBar } from '@/components/search-bar';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/hooks/use-auth';
import {
  useDeleteHistoryJob,
  useJobHistory,
  useRestoreHistoryJob,
} from '@/hooks/use-job-history';
import { useTheme } from '@/hooks/use-theme';
import type { JobHistoryItem } from '@/services/jobHistory';
import { formatDate } from '@/utils/format';

type SortOrder = 'newest' | 'oldest';
type ArchiveMode = 'active' | 'deleted';

const SORT_OPTIONS: readonly { label: string; value: SortOrder }[] = [
  { label: 'Newest First', value: 'newest' },
  { label: 'Oldest First', value: 'oldest' },
];

const ARCHIVE_OPTIONS: readonly { label: string; value: ArchiveMode }[] = [
  { label: 'Active History', value: 'active' },
  { label: 'Deleted Archive', value: 'deleted' },
];

const VISIBILITY_OPTIONS: readonly { label: string; value: 'all' | 'GLOBAL' | 'PRIVATE' }[] = [
  { label: 'All Jobs', value: 'all' },
  { label: 'Global', value: 'GLOBAL' },
  { label: 'Personal', value: 'PRIVATE' },
];

function formatDeadlineShort(value?: string | null): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function buildMobileJobSubline(job: JobHistoryItem): string {
  const parts: string[] = [];
  const loc = typeof job.location === 'string' ? job.location.trim() : '';
  const work = typeof (job.workArrangement || job.remoteType) === 'string' ? (job.workArrangement || job.remoteType || '').trim() : '';
  const emp = typeof (job.employmentType || job.jobType) === 'string' ? (job.employmentType || job.jobType || '').trim() : '';
  if (loc) parts.push(loc);
  if (work && (!loc || !loc.toLowerCase().includes(work.toLowerCase()))) parts.push(work);
  if (emp && !parts.some((p) => p.toLowerCase().includes(emp.toLowerCase()))) parts.push(emp);
  return parts.join(' · ');
}

export default function JobHistoryScreen() {
  const theme = useTheme();
  const { isAdmin } = useAuth();

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortOrder>('newest');
  const [archiveMode, setArchiveMode] = useState<ArchiveMode>('active');
  const [selectedYear, setSelectedYear] = useState<string>('all');
  const [selectedMonth, setSelectedMonth] = useState<string>('all');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'GLOBAL' | 'PRIVATE'>('all');
  const [page, setPage] = useState(1);

  const [collapsedYears, setCollapsedYears] = useState<Record<number, boolean>>({});
  const [collapsedMonths, setCollapsedMonths] = useState<Record<string, boolean>>({});
  const [busyJobId, setBusyJobId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const yearNum = selectedYear === 'all' ? undefined : Number(selectedYear);
  const monthNum = selectedMonth === 'all' ? undefined : Number(selectedMonth);

  const queryParams = useMemo(
    () => ({
      search: search || undefined,
      year: yearNum,
      month: monthNum,
      visibility: !isAdmin && visibilityFilter !== 'all' ? visibilityFilter : undefined,
      sort,
      onlyDeleted: isAdmin && archiveMode === 'deleted',
      page,
      pageSize: 25,
    }),
    [search, yearNum, monthNum, isAdmin, visibilityFilter, sort, archiveMode, page],
  );

  const { data, isLoading, isError, error, isRefetching, refetch } = useJobHistory(queryParams);
  const deleteMutation = useDeleteHistoryJob();
  const restoreMutation = useRestoreHistoryJob();

  const yearChipOptions = useMemo(() => {
    const facetsYears = data?.facets?.years ?? [];
    return [
      { label: 'All Years', value: 'all' },
      ...facetsYears.map((y) => ({ label: `${y.year} (${y.count})`, value: String(y.year) })),
    ];
  }, [data?.facets?.years]);

  const monthChipOptions = useMemo(() => {
    if (selectedYear === 'all') return [];
    const found = (data?.facets?.years ?? []).find((y) => String(y.year) === selectedYear);
    if (!found) return [];
    return [
      { label: 'All Months', value: 'all' },
      ...found.months.map((m) => ({
        label: `${m.monthName.slice(0, 3)} (${m.count})`,
        value: String(m.month),
      })),
    ];
  }, [data?.facets?.years, selectedYear]);

  const toggleYear = useCallback((y: number) => {
    setCollapsedYears((prev) => ({ ...prev, [y]: !prev[y] }));
  }, []);

  const toggleMonth = useCallback((y: number, m: number) => {
    const key = `${y}-${m}`;
    setCollapsedMonths((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleConfirmDelete = useCallback(
    (job: JobHistoryItem) => {
      if (busyJobId !== null) return;
      Alert.alert(
        'Delete Job?',
        `Are you sure you want to delete "${job.title}" at ${job.company}?\n\nThis job will no longer appear in active job listings or analytics.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: () => {
              setBusyJobId(job.id);
              setFeedback(null);
              void deleteMutation
                .mutateAsync({ id: job.id })
                .then(() => {
                  setFeedback({
                    kind: 'success',
                    text: `Deleted "${job.title}" (${job.company}).`,
                  });
                })
                .catch((err: unknown) => {
                  const message =
                    err instanceof Error && err.message
                      ? err.message
                      : 'Failed to delete job. You may not have permission.';
                  setFeedback({ kind: 'error', text: message });
                })
                .finally(() => {
                  setBusyJobId(null);
                });
            },
          },
        ],
      );
    },
    [busyJobId, deleteMutation],
  );

  const handleConfirmRestore = useCallback(
    (job: JobHistoryItem) => {
      if (!isAdmin || busyJobId !== null) return;
      Alert.alert(
        'Restore Job?',
        `Restore "${job.title}" at ${job.company} back to active listings?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Restore',
            onPress: () => {
              setBusyJobId(job.id);
              setFeedback(null);
              void restoreMutation
                .mutateAsync(job.id)
                .then(() => {
                  setFeedback({
                    kind: 'success',
                    text: `Restored "${job.title}" (${job.company}).`,
                  });
                })
                .catch((err: unknown) => {
                  const message =
                    err instanceof Error && err.message ? err.message : 'Failed to restore job.';
                  setFeedback({ kind: 'error', text: message });
                })
                .finally(() => {
                  setBusyJobId(null);
                });
            },
          },
        ],
      );
    },
    [busyJobId, isAdmin, restoreMutation],
  );

  const resetFilters = useCallback(() => {
    setSearchInput('');
    setSearch('');
    setSelectedYear('all');
    setSelectedMonth('all');
    setVisibilityFilter('all');
    setSort('newest');
    setArchiveMode('active');
    setPage(1);
  }, []);

  const stats = data?.stats;
  const grouped = data?.grouped ?? [];
  const meta = data?.meta;

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScreenHeader
          title="Job History"
          subtitle={isAdmin ? 'System-wide archive by creation date' : 'Your chronological job archive'}
        />

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} />}>
          {stats ? (
            <View style={styles.statsGrid}>
              <Card style={styles.statTile} padding="two">
                <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                  Active Jobs
                </ThemedText>
                <ThemedText type="subtitle">{stats.totalActiveJobs}</ThemedText>
              </Card>
              <Card style={styles.statTile} padding="two">
                <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                  This Month
                </ThemedText>
                <ThemedText type="subtitle">{stats.jobsThisMonth}</ThemedText>
              </Card>
              <Card style={styles.statTile} padding="two">
                <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                  This Year
                </ThemedText>
                <ThemedText type="subtitle">{stats.jobsThisYear}</ThemedText>
              </Card>
              {isAdmin && typeof stats.deletedJobsCount === 'number' ? (
                <Card style={styles.statTile} padding="two">
                  <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                    Deleted
                  </ThemedText>
                  <ThemedText type="subtitle">{stats.deletedJobsCount}</ThemedText>
                </Card>
              ) : null}
            </View>
          ) : null}

          <SearchBar
            value={searchInput}
            onChangeText={setSearchInput}
            placeholder="Search company or job title…"
            onSubmit={() => {
              setSearch(searchInput.trim());
              setPage(1);
            }}
          />

          <View style={styles.filterGroup}>
            {isAdmin ? (
              <FilterChips
                label="Archive view"
                options={ARCHIVE_OPTIONS}
                value={archiveMode}
                onChange={(v) => {
                  setArchiveMode(v);
                  setPage(1);
                }}
              />
            ) : (
              <FilterChips
                label="Visibility filter"
                options={VISIBILITY_OPTIONS}
                value={visibilityFilter}
                onChange={(v) => {
                  setVisibilityFilter(v);
                  setPage(1);
                }}
              />
            )}

            <FilterChips
              label="Sort order"
              options={SORT_OPTIONS}
              value={sort}
              onChange={(v) => {
                setSort(v);
                setPage(1);
              }}
            />

            {yearChipOptions.length > 1 ? (
              <FilterChips
                label="Filter by year"
                options={yearChipOptions}
                value={selectedYear}
                onChange={(v) => {
                  setSelectedYear(v);
                  setSelectedMonth('all');
                  setPage(1);
                }}
              />
            ) : null}

            {monthChipOptions.length > 1 ? (
              <FilterChips
                label="Filter by month"
                options={monthChipOptions}
                value={selectedMonth}
                onChange={(v) => {
                  setSelectedMonth(v);
                  setPage(1);
                }}
              />
            ) : null}
          </View>

          {feedback ? (
            <Card
              style={{
                borderColor: feedback.kind === 'error' ? theme.danger : theme.success,
              }}
              padding="two">
              <ThemedText
                type="small"
                style={{ color: feedback.kind === 'error' ? theme.danger : theme.success }}>
                {feedback.text}
              </ThemedText>
            </Card>
          ) : null}

          {isLoading ? (
            <LoadingState label="Loading job history…" />
          ) : isError ? (
            <ErrorState error={error} onRetry={() => void refetch()} />
          ) : grouped.length === 0 ? (
            <EmptyState
              title="No jobs found"
              subtitle="No jobs match the selected year, month, or search filter."
              actionLabel="Reset filters"
              onActionPress={resetFilters}
            />
          ) : (
            <View style={styles.tree}>
              {grouped.map((yearGroup) => {
                const isYearCollapsed = Boolean(collapsedYears[yearGroup.year]);
                return (
                  <View key={yearGroup.year} style={styles.yearSection}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${yearGroup.year}, ${yearGroup.totalCount} jobs`}
                      onPress={() => toggleYear(yearGroup.year)}
                      style={[
                        styles.yearHeader,
                        { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                      ]}>
                      <View style={styles.headerLeft}>
                        <ThemedText type="headline">
                          {isYearCollapsed ? '▸' : '▾'} {yearGroup.year}
                        </ThemedText>
                      </View>
                      <View style={[styles.countBadge, { backgroundColor: theme.backgroundSelected }]}>
                        <ThemedText type="caption" style={{ color: theme.tint }}>
                          {yearGroup.totalCount} {yearGroup.totalCount === 1 ? 'job' : 'jobs'}
                        </ThemedText>
                      </View>
                    </Pressable>

                    {!isYearCollapsed ? (
                      <View style={styles.monthsList}>
                        {yearGroup.months.map((monthGroup) => {
                          const monthKey = `${yearGroup.year}-${monthGroup.month}`;
                          const isMonthCollapsed = Boolean(collapsedMonths[monthKey]);
                          return (
                            <View key={monthKey} style={styles.monthSection}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`${monthGroup.monthName} ${yearGroup.year}, ${monthGroup.totalCount} jobs`}
                                onPress={() => toggleMonth(yearGroup.year, monthGroup.month)}
                                style={[
                                  styles.monthHeader,
                                  {
                                    backgroundColor: theme.backgroundElement,
                                    borderColor: theme.border,
                                  },
                                ]}>
                                <ThemedText type="smallBold">
                                  {isMonthCollapsed ? '▸' : '▾'} {monthGroup.monthName}
                                </ThemedText>
                                <ThemedText type="caption" themeColor="textSecondary">
                                  {monthGroup.totalCount} {monthGroup.totalCount === 1 ? 'job' : 'jobs'}
                                </ThemedText>
                              </Pressable>

                              {!isMonthCollapsed ? (
                                <View style={styles.jobsList}>
                                  {monthGroup.jobs.map((job) => {
                                    const isBusy = busyJobId === job.id;
                                    const subline = buildMobileJobSubline(job);
                                    const compText = job.compensation || job.salaryText;
                                    const topSkills = Array.isArray(job.skills) ? job.skills.filter(Boolean).slice(0, 3) : [];
                                    const deadlineText = formatDeadlineShort(job.applicationDeadline);
                                    return (
                                      <Card key={job.id} style={styles.jobCard} padding="three">
                                        <Pressable
                                          onPress={() => router.push(`/job/${job.id}`)}
                                          style={styles.jobMain}>
                                          <View style={styles.jobTopRow}>
                                            <View style={styles.jobTitles}>
                                              <ThemedText type="headline" numberOfLines={2}>
                                                {job.title}
                                              </ThemedText>
                                              <ThemedText type="smallBold" themeColor="textSecondary" numberOfLines={2}>
                                                {job.company}
                                              </ThemedText>
                                              {subline ? (
                                                <ThemedText type="caption" themeColor="textSecondary" numberOfLines={1}>
                                                  {subline}
                                                </ThemedText>
                                              ) : null}
                                            </View>
                                            {isAdmin && job.visibility ? (
                                              <View
                                                style={[
                                                  styles.visPill,
                                                  { backgroundColor: theme.backgroundSelected },
                                                ]}>
                                                <ThemedText type="caption" themeColor="tint">
                                                  {job.visibility}
                                                </ThemedText>
                                              </View>
                                            ) : null}
                                          </View>

                                          {compText ? (
                                            <ThemedText type="smallBold" themeColor="tint">
                                              {compText}
                                            </ThemedText>
                                          ) : null}

                                          {topSkills.length > 0 ? (
                                            <ThemedText type="caption" themeColor="textSecondary" numberOfLines={2}>
                                              Skills: {topSkills.join(' · ')}
                                            </ThemedText>
                                          ) : null}

                                          {deadlineText ? (
                                            <ThemedText type="caption" themeColor="textSecondary">
                                              Application deadline: {deadlineText}
                                            </ThemedText>
                                          ) : null}

                                          {isAdmin ? (
                                            <View style={styles.metaRow}>
                                              <ThemedText type="caption" themeColor="textSecondary">
                                                Created {formatDate(job.createdAt)}
                                              </ThemedText>
                                              {job.sourceType ? (
                                                <ThemedText type="caption" themeColor="textSecondary">
                                                  • {job.sourceType}
                                                </ThemedText>
                                              ) : null}
                                              {job.ownerLabel ? (
                                                <ThemedText type="caption" themeColor="textSecondary">
                                                  • {job.ownerLabel}
                                                </ThemedText>
                                              ) : null}
                                            </View>
                                          ) : null}
                                        </Pressable>

                                        {job.canDelete || job.canRestore ? (
                                          <View style={styles.actionsRow}>
                                            {job.canDelete ? (
                                              <Pressable
                                                accessibilityRole="button"
                                                accessibilityLabel={`Delete ${job.title}`}
                                                disabled={isBusy}
                                                onPress={() => handleConfirmDelete(job)}
                                                style={[
                                                  styles.actionBtn,
                                                  {
                                                    borderColor: theme.danger,
                                                    opacity: isBusy ? 0.6 : 1,
                                                  },
                                                ]}>
                                                {isBusy ? (
                                                  <ActivityIndicator size="small" color={theme.danger} />
                                                ) : (
                                                  <ThemedText
                                                    type="smallBold"
                                                    style={{ color: theme.danger }}>
                                                    Delete
                                                  </ThemedText>
                                                )}
                                              </Pressable>
                                            ) : null}

                                            {job.canRestore ? (
                                              <Pressable
                                                accessibilityRole="button"
                                                accessibilityLabel={`Restore ${job.title}`}
                                                disabled={isBusy}
                                                onPress={() => handleConfirmRestore(job)}
                                                style={[
                                                  styles.actionBtn,
                                                  {
                                                    borderColor: theme.tint,
                                                    opacity: isBusy ? 0.6 : 1,
                                                  },
                                                ]}>
                                                {isBusy ? (
                                                  <ActivityIndicator size="small" color={theme.tint} />
                                                ) : (
                                                  <ThemedText
                                                    type="smallBold"
                                                    style={{ color: theme.tint }}>
                                                    Restore
                                                  </ThemedText>
                                                )}
                                              </Pressable>
                                            ) : null}
                                          </View>
                                        ) : null}
                                      </Card>
                                    );
                                  })}
                                </View>
                              ) : null}
                            </View>
                          );
                        })}
                      </View>
                    ) : null}
                  </View>
                );
              })}

              {meta && meta.totalPages > 1 ? (
                <View style={styles.paginationRow}>
                  <Pressable
                    accessibilityRole="button"
                    disabled={page <= 1}
                    onPress={() => setPage((p) => Math.max(1, p - 1))}
                    style={[
                      styles.pageBtn,
                      {
                        borderColor: theme.border,
                        backgroundColor: theme.backgroundElement,
                        opacity: page <= 1 ? 0.45 : 1,
                      },
                    ]}>
                    <ThemedText type="smallBold">Previous</ThemedText>
                  </Pressable>
                  <ThemedText type="small" themeColor="textSecondary">
                    Page {meta.page} of {meta.totalPages}
                  </ThemedText>
                  <Pressable
                    accessibilityRole="button"
                    disabled={page >= meta.totalPages}
                    onPress={() => setPage((p) => p + 1)}
                    style={[
                      styles.pageBtn,
                      {
                        borderColor: theme.border,
                        backgroundColor: theme.backgroundElement,
                        opacity: page >= meta.totalPages ? 0.45 : 1,
                      },
                    ]}>
                    <ThemedText type="smallBold">Next</ThemedText>
                  </Pressable>
                </View>
              ) : null}
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safeArea: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: {
    paddingHorizontal: Layout.gutter,
    paddingBottom: Spacing.six,
    gap: Spacing.three,
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  statTile: {
    flexGrow: 1,
    flexBasis: '46%',
    minWidth: 120,
    gap: 2,
    borderRadius: Radius.md,
  },
  filterGroup: {
    gap: Spacing.two,
  },
  tree: {
    gap: Spacing.three,
  },
  yearSection: {
    gap: Spacing.two,
  },
  yearHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 4,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth * 2,
    minHeight: 48,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
  },
  countBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  monthsList: {
    paddingLeft: Spacing.two,
    gap: Spacing.two,
  },
  monthSection: {
    gap: Spacing.two,
  },
  monthHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 2,
    borderRadius: Radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 42,
  },
  jobsList: {
    gap: Spacing.two,
  },
  jobCard: {
    borderRadius: Radius.lg,
    gap: Spacing.two,
  },
  jobMain: {
    gap: Spacing.one + 2,
  },
  jobTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  jobTitles: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  visPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    flexShrink: 0,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  actionsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: Spacing.two,
    paddingTop: Spacing.one,
  },
  actionBtn: {
    minHeight: 38,
    minWidth: 88,
    paddingHorizontal: 14,
    borderRadius: Radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  paginationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: Spacing.two,
    gap: Spacing.two,
  },
  pageBtn: {
    minHeight: 42,
    paddingHorizontal: 16,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth * 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
