import { Redirect, router } from 'expo-router';
import { useMemo, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApplicationRow } from '@/components/application-row';
import { Button } from '@/components/button';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { Fab } from '@/components/fab';
import { FilterChips } from '@/components/filter-chips';
import { LoadingState } from '@/components/loading-state';
import { ScreenHeader } from '@/components/screen-header';
import { SearchBar } from '@/components/search-bar';
import { ThemedView } from '@/components/themed-view';
import { Layout, Spacing } from '@/constants/theme';
import { useApplications } from '@/hooks/use-applications';
import { useAuth } from '@/hooks/use-auth';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useTheme } from '@/hooks/use-theme';
import type { AppliedJob } from '@/types/applications';

const STATUS_OPTIONS = [
  { label: 'All', value: 'All' },
  { label: 'Interested', value: 'Interested' },
  { label: 'Applied', value: 'Applied' },
  { label: 'Interview', value: 'Interview Scheduled' },
  { label: 'Assessment', value: 'Assessment' },
  { label: 'Offer', value: 'Offer Received' },
  { label: 'Rejected', value: 'Rejected' },
  { label: 'Withdrawn', value: 'Withdrawn' },
] as const;

export default function ApplicationsTabScreen() {
  const { isAdmin, can } = useAuth();
  if (isAdmin || !can('applications')) return <Redirect href="/" />;
  return <ApplicationsTabContent />;
}

function ApplicationsTabContent() {
  const theme = useTheme();
  const { data, isLoading, isError, error, refetch, isRefetching } = useApplications();
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const debouncedSearch = useDebouncedValue(searchText, 250);

  const visible = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    return (data ?? []).filter((item) => {
      if (statusFilter !== 'All') {
        const s = (item.status || '').toLowerCase();
        const target = statusFilter.toLowerCase();
        const interviewMatch = target === 'interview scheduled' && (s === 'interview' || s === 'interview scheduled');
        const offerMatch = target === 'offer received' && (s === 'offer' || s === 'offer received');
        if (s !== target && !interviewMatch && !offerMatch) return false;
      }
      if (!q) return true;
      return `${item.title} ${item.company} ${item.location ?? ''} ${item.notes ?? ''}`.toLowerCase().includes(q);
    });
  }, [data, statusFilter, debouncedSearch]);

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScreenHeader
          title="Job Tracker"
          subtitle={`${data?.length ?? 0} tracked applications`}
          right={
            <View style={{ flexDirection: 'row', gap: 6 }}>
              <Button label="Queue" size="sm" variant="ghost" onPress={() => router.push('/engine-applications')} />
            </View>
          }
        />

        <View style={styles.controls}>
          <SearchBar value={searchText} onChangeText={setSearchText} placeholder="Search company, role, notes..." />
          <FilterChips
            options={STATUS_OPTIONS}
            value={statusFilter}
            onChange={setStatusFilter}
            label="Filter applications by status"
          />
        </View>

        {isLoading ? (
          <LoadingState label="Loading your applications…" />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : (
          <FlatList<AppliedJob>
            data={visible}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            refreshControl={
              <RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} tintColor={theme.tint} />
            }
            ItemSeparatorComponent={() => <View style={{ height: Spacing.two }} />}
            renderItem={({ item }) => <ApplicationRow item={item} />}
            ListEmptyComponent={
              <EmptyState
                title={statusFilter === 'All' ? 'No applications tracked yet' : `No ${statusFilter} entries`}
                subtitle="Track jobs from the Matched Jobs tab or add one manually."
                actionLabel="+ Add Application"
                onActionPress={() => router.push('/application/add')}
              />
            }
          />
        )}

        <Fab label="Add job" onPress={() => router.push('/application/add')} />
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safeArea: { flex: 1, gap: Spacing.two },
  controls: { paddingHorizontal: Layout.gutter, gap: Spacing.two },
  listContent: { flexGrow: 1, paddingHorizontal: Layout.gutter, paddingBottom: 96 },
});
