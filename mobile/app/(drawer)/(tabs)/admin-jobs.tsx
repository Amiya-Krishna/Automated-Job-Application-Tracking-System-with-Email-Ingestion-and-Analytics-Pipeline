import { Redirect, router } from 'expo-router';
import { useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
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
import { useAdminJobMutations, useAdminJobs } from '@/hooks/use-admin';
import { useAuth } from '@/hooks/use-auth';
import { useTheme } from '@/hooks/use-theme';
import type { AdminJobItem } from '@/services/admin';
import { ApiError } from '@/types/api';

const VISIBILITY_FILTERS = [
  { label: 'All', value: 'ALL' },
  { label: 'Global', value: 'GLOBAL' },
  { label: 'Private', value: 'PRIVATE' },
] as const;

const SOURCE_FILTERS = [
  { label: 'All Sources', value: 'ALL' },
  { label: 'Discovery', value: 'DISCOVERY' },
  { label: 'Manual', value: 'MANUAL' },
  { label: 'Email', value: 'EMAIL' },
  { label: 'Extension', value: 'BROWSER_EXTENSION' },
] as const;

export default function AdminJobsScreen() {
  const { isAdmin, can } = useAuth();
  const theme = useTheme();
  const [search, setSearch] = useState('');
  const [visibility, setVisibility] = useState<string>('ALL');
  const [sourceType, setSourceType] = useState<string>('ALL');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch, isRefetching } = useAdminJobs({
    q: search.trim() || undefined,
    visibility: visibility === 'ALL' ? undefined : visibility,
    sourceType: sourceType === 'ALL' ? undefined : sourceType,
    pageSize: 50,
  });
  const { remove } = useAdminJobMutations();

  if (!isAdmin || !can('adminJobs')) {
    return <Redirect href="/" />;
  }

  const jobs = data?.data ?? [];

  const confirmDelete = (item: AdminJobItem) => {
    setDeleteError(null);
    Alert.alert(
      'Delete job from catalog?',
      `Remove "${item.title}" at ${item.companyName || item.company}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await remove.mutateAsync(item.id);
            } catch (err) {
              setDeleteError(err instanceof ApiError ? err.message : 'Failed to delete job.');
            }
          },
        },
      ],
    );
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader
          title="System Catalog"
          subtitle={data?.meta ? `${data.meta.total} total indexed jobs` : 'Global & system jobs'}
        />

        <View style={styles.controls}>
          <View style={styles.topRow}>
            <View style={{ flex: 1 }}>
              <SearchBar value={search} onChangeText={setSearch} placeholder="Search title, company, location..." />
            </View>
            <Button label="+ Global" size="sm" onPress={() => router.push('/admin/add-job')} />
          </View>

          <FilterChips
            options={VISIBILITY_FILTERS}
            value={visibility}
            onChange={setVisibility}
            label="Visibility filter"
          />
          <FilterChips
            options={SOURCE_FILTERS}
            value={sourceType}
            onChange={setSourceType}
            label="Source type filter"
          />

          {deleteError ? (
            <ThemedText type="small" themeColor="danger">
              {deleteError}
            </ThemedText>
          ) : null}
        </View>

        {isLoading ? (
          <LoadingState label="Loading system catalog..." />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : (
          <FlatList
            data={jobs}
            keyExtractor={(item) => String(item.id)}
            contentContainerStyle={styles.listContent}
            refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} />}
            ItemSeparatorComponent={() => <View style={{ height: Spacing.two }} />}
            renderItem={({ item }) => {
              const isGlobal = item.visibility === 'GLOBAL';
              return (
                <Card style={styles.card}>
                  <Pressable onPress={() => router.push({ pathname: '/job/[id]', params: { id: String(item.id) } })}>
                    <View style={styles.cardTop}>
                      <View style={{ flex: 1 }}>
                        <ThemedText type="headline" numberOfLines={2}>
                          {item.title}
                        </ThemedText>
                        <ThemedText type="small" themeColor="textSecondary">
                          {item.companyName || item.company}
                          {item.location ? ` · ${item.location}` : ''}
                        </ThemedText>
                      </View>
                      <View
                        style={[
                          styles.badge,
                          { backgroundColor: isGlobal ? theme.backgroundSelected : theme.accentSoft },
                        ]}>
                        <ThemedText type="caption" style={{ color: isGlobal ? theme.tint : theme.accent }}>
                          {item.visibility}
                        </ThemedText>
                      </View>
                    </View>
                    <View style={styles.metaRow}>
                      <ThemedText type="caption" themeColor="textSecondary">
                        {item.sourceName || item.sourceType || 'system'} · {item.createdByRole}
                      </ThemedText>
                      {item.salaryText || item.salary_text ? (
                        <ThemedText type="caption" themeColor="tint">
                          {item.salaryText || item.salary_text}
                        </ThemedText>
                      ) : null}
                    </View>
                  </Pressable>
                  <View style={styles.actions}>
                    <Button
                      label="View"
                      size="sm"
                      variant="secondary"
                      onPress={() => router.push({ pathname: '/job/[id]', params: { id: String(item.id) } })}
                    />
                    <Button
                      label="Remove"
                      size="sm"
                      variant="danger"
                      loading={remove.isPending}
                      onPress={() => confirmDelete(item)}
                    />
                  </View>
                </Card>
              );
            }}
            ListEmptyComponent={
              <EmptyState
                title="No jobs match these filters"
                subtitle="Publish a global opening or run platform discovery to populate the catalog."
                actionLabel="+ Global Job"
                onActionPress={() => router.push('/admin/add-job')}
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
  safe: { flex: 1, gap: Spacing.two },
  controls: { paddingHorizontal: Layout.gutter, gap: Spacing.two },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  listContent: { flexGrow: 1, paddingHorizontal: Layout.gutter, paddingBottom: Spacing.five },
  card: { gap: Spacing.two },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: Spacing.two },
  badge: { borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: Spacing.one },
  actions: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.one },
});
