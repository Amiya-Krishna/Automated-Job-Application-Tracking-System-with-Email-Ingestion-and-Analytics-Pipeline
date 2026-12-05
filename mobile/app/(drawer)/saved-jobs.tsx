import { Redirect } from 'expo-router';
import { FlatList, RefreshControl, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { JobCard } from '@/components/job-card';
import { LoadingState } from '@/components/loading-state';
import { ScreenHeader } from '@/components/screen-header';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/hooks/use-auth';
import { useSavedJobs } from '@/hooks/use-saved-jobs';
import type { EngineJob } from '@/types/jobs';

export default function SavedJobsScreen() {
  const { isAdmin, can } = useAuth();
  const { jobs, isLoading, isError, error, refetch, toggleSaved } = useSavedJobs();

  if (isAdmin || !can('bookmarks')) {
    return <Redirect href="/" />;
  }

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScreenHeader title="Saved Jobs" subtitle="Synced across Web & Mobile" />

        {isLoading ? (
          <LoadingState label="Loading saved jobs…" />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : (
          <FlatList<EngineJob>
            data={jobs}
            keyExtractor={(item) => String(item.id)}
            renderItem={({ item }) => (
              <JobCard item={item} isSaved onToggleSaved={() => toggleSaved(item)} />
            )}
            refreshControl={<RefreshControl refreshing={false} onRefresh={() => void refetch()} />}
            ItemSeparatorComponent={() => <ThemedView style={{ height: Spacing.two }} />}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={
              <EmptyState
                title="No saved jobs yet"
                subtitle="Tap the bookmark icon on any job in the Jobs tab to save it to your account."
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
  safeArea: { flex: 1, gap: Spacing.three },
  listContent: {
    flexGrow: 1,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.six,
  },
});
