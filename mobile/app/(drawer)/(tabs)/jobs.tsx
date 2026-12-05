import { Redirect } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { FilterChips } from '@/components/filter-chips';
import { JobCard } from '@/components/job-card';
import { LoadingState } from '@/components/loading-state';
import { ScreenHeader } from '@/components/screen-header';
import { SearchBar } from '@/components/search-bar';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useApplications, useTrackEngineJob } from '@/hooks/use-applications';
import { useAuth } from '@/hooks/use-auth';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useSavedFilterMutations, useSavedFilters } from '@/hooks/use-filters';
import { useJobsInfinite } from '@/hooks/use-jobs';
import { useSavedJobs } from '@/hooks/use-saved-jobs';
import { useSources } from '@/hooks/use-sources';
import { useTheme } from '@/hooks/use-theme';
import type { EngineJob } from '@/types/jobs';

const VISIBILITY_OPTIONS = [
  { label: 'All Visibility', value: 'ALL' },
  { label: 'Global Jobs', value: 'GLOBAL' },
  { label: 'Personal Jobs', value: 'PRIVATE' },
] as const;

const SOURCE_OPTIONS = [
  { label: 'All Sources', value: 'ALL' },
  { label: 'Discovery', value: 'DISCOVERY' },
  { label: 'Manual', value: 'MANUAL' },
  { label: 'Email', value: 'EMAIL' },
  { label: 'Extension', value: 'BROWSER_EXTENSION' },
] as const;

const REMOTE_OPTIONS = [
  { label: 'All Work Modes', value: 'ALL' },
  { label: 'Remote', value: 'remote' },
  { label: 'Hybrid', value: 'hybrid' },
  { label: 'Onsite', value: 'onsite' },
] as const;

const SORT_OPTIONS = [
  { label: 'Newest', value: 'newest' },
  { label: 'Best Match', value: 'score' },
  { label: 'Company A–Z', value: 'company' },
] as const;

export default function JobsScreen() {
  const { isAdmin, can } = useAuth();
  if (isAdmin || !can('matchedJobs')) return <Redirect href="/" />;
  return <JobsScreenContent />;
}

function JobsScreenContent() {
  const theme = useTheme();
  const [searchText, setSearchText] = useState('');
  const [visibility, setVisibility] = useState<string>('ALL');
  const [source, setSource] = useState<string>('ALL');
  const [remoteType, setRemoteType] = useState<string>('ALL');
  const [sort, setSort] = useState<string>('newest');
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);

  const debouncedSearch = useDebouncedValue(searchText, 300);

  const queryParams = useMemo(
    () => ({
      q: debouncedSearch.trim() || undefined,
      visibility: visibility === 'ALL' ? undefined : visibility,
      source: source === 'ALL' ? undefined : source,
      remoteType: remoteType === 'ALL' ? undefined : remoteType,
      bookmarked: bookmarkedOnly ? true : undefined,
      sort,
      pageSize: 25,
    }),
    [debouncedSearch, visibility, source, remoteType, bookmarkedOnly, sort],
  );

  const jobsQ = useJobsInfinite(queryParams);
  const sourcesQ = useSources();
  const appsQ = useApplications();
  const { isSaved, toggleSaved } = useSavedJobs();
  const trackJob = useTrackEngineJob();
  const presetsQ = useSavedFilters();
  const presetMutations = useSavedFilterMutations();

  const sourceNameById = useMemo(() => {
    const map = new Map<number, string>();
    for (const src of sourcesQ.data ?? []) {
      map.set(src.id, src.name);
    }
    return map;
  }, [sourcesQ.data]);

  const appliedStatusByJobId = useMemo(() => {
    const map = new Map<number, string>();
    for (const app of appsQ.data ?? []) {
      if (app.engineJobId) {
        map.set(Number(app.engineJobId), app.status);
      }
    }
    return map;
  }, [appsQ.data]);

  const jobs = useMemo(() => jobsQ.data?.pages.flatMap((page) => page.jobs) ?? [], [jobsQ.data]);
  const totalCount = jobsQ.data?.pages[0]?.meta.total ?? jobs.length;

  const saveCurrentPreset = () => {
    const parts = [visibility !== 'ALL' ? visibility : null, remoteType !== 'ALL' ? remoteType : null, source !== 'ALL' ? source : null, debouncedSearch.trim() || null].filter(Boolean);
    const name = parts.length > 0 ? parts.join(' · ') : `Feed (${sort})`;
    void presetMutations.create.mutateAsync({
      name,
      filters: {
        q: debouncedSearch.trim() || undefined,
        visibility: visibility === 'ALL' ? undefined : visibility,
        source: source === 'ALL' ? undefined : source,
        remoteType: remoteType === 'ALL' ? undefined : remoteType,
        bookmarked: bookmarkedOnly || undefined,
        sort,
      },
    });
  };

  const applyPreset = (filters: Record<string, unknown>) => {
    setSearchText(typeof filters.q === 'string' ? filters.q : '');
    setVisibility(typeof filters.visibility === 'string' ? filters.visibility : 'ALL');
    setSource(typeof filters.source === 'string' ? filters.source : 'ALL');
    setRemoteType(typeof filters.remoteType === 'string' ? filters.remoteType : 'ALL');
    setBookmarkedOnly(Boolean(filters.bookmarked));
    setSort(typeof filters.sort === 'string' ? filters.sort : 'newest');
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScreenHeader title="Matched Jobs" subtitle={`${totalCount} visible jobs (global + personal)`} />

        <View style={styles.controls}>
          <SearchBar
            value={searchText}
            onChangeText={setSearchText}
            placeholder="Search role, company, location, or skill..."
          />

          <FilterChips
            options={VISIBILITY_OPTIONS}
            value={visibility}
            onChange={setVisibility}
            label="Visibility filter"
          />

          <FilterChips options={SOURCE_OPTIONS} value={source} onChange={setSource} label="Source filter" />

          <FilterChips options={REMOTE_OPTIONS} value={remoteType} onChange={setRemoteType} label="Work mode filter" />

          <FilterChips options={SORT_OPTIONS} value={sort} onChange={setSort} label="Sort order" />

          <View style={styles.presetToolbar}>
            <Button
              label={bookmarkedOnly ? 'Bookmarked Only ★' : 'All Jobs ☆'}
              size="sm"
              variant={bookmarkedOnly ? 'primary' : 'secondary'}
              onPress={() => setBookmarkedOnly((prev) => !prev)}
            />
            <Button
              label="Save Filter"
              size="sm"
              variant="ghost"
              loading={presetMutations.create.isPending}
              onPress={saveCurrentPreset}
            />
          </View>

          {presetsQ.data && presetsQ.data.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presetsRow}>
              {presetsQ.data.map((preset) => (
                <Card key={preset.id} padding="two" style={styles.presetChip}>
                  <Pressable onPress={() => applyPreset(preset.filters as Record<string, unknown>)}>
                    <ThemedText type="caption" themeColor="tint">
                      {preset.name}
                    </ThemedText>
                  </Pressable>
                  <Pressable
                    accessibilityLabel={`Remove preset ${preset.name}`}
                    onPress={() =>
                      Alert.alert('Delete saved filter?', preset.name, [
                        { text: 'Cancel', style: 'cancel' },
                        { text: 'Delete', style: 'destructive', onPress: () => void presetMutations.remove.mutateAsync(preset.id) },
                      ])
                    }>
                    <ThemedText type="caption" themeColor="danger">
                      ✕
                    </ThemedText>
                  </Pressable>
                </Card>
              ))}
            </ScrollView>
          ) : null}
        </View>

        {jobsQ.isLoading ? (
          <LoadingState label="Loading visible jobs…" />
        ) : jobsQ.isError ? (
          <ErrorState error={jobsQ.error} onRetry={() => void jobsQ.refetch()} />
        ) : (
          <FlatList<EngineJob>
            data={jobs}
            keyExtractor={(item) => String(item.id)}
            contentContainerStyle={styles.listContent}
            refreshControl={
              <RefreshControl
                refreshing={jobsQ.isRefetching && !jobsQ.isFetchingNextPage}
                onRefresh={() => void jobsQ.refetch()}
                tintColor={theme.tint}
              />
            }
            ItemSeparatorComponent={() => <View style={{ height: Spacing.two }} />}
            renderItem={({ item }) => (
              <JobCard
                item={item}
                sourceName={item.job_sources?.name ?? (item.source_id ? sourceNameById.get(item.source_id) : undefined)}
                appliedStatus={appliedStatusByJobId.get(item.id) ?? item.trackedJob?.status ?? undefined}
                isSaved={isSaved(item.id, item.isBookmarked)}
                onToggleSaved={() => void toggleSaved(item)}
                onQuickTrack={() =>
                  void trackJob.mutateAsync({ jobId: item.id, input: { status: 'Interested' } })
                }
              />
            )}
            onEndReachedThreshold={0.4}
            onEndReached={() => {
              if (jobsQ.hasNextPage && !jobsQ.isFetchingNextPage) {
                void jobsQ.fetchNextPage();
              }
            }}
            ListEmptyComponent={
              <EmptyState
                title="No jobs match your filters"
                subtitle="Try clearing filters or broadening your search query."
                actionLabel="Reset filters"
                onActionPress={() => {
                  setSearchText('');
                  setVisibility('ALL');
                  setSource('ALL');
                  setRemoteType('ALL');
                  setBookmarkedOnly(false);
                }}
              />
            }
          />
        )}
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safeArea: { flex: 1, gap: Spacing.two },
  controls: { paddingHorizontal: Layout.gutter, gap: Spacing.two },
  presetToolbar: { flexDirection: 'row', gap: Spacing.two, alignItems: 'center' },
  presetsRow: { gap: Spacing.two, paddingVertical: 2 },
  presetChip: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: Radius.pill },
  listContent: { flexGrow: 1, paddingHorizontal: Layout.gutter, paddingBottom: Spacing.five },
});
