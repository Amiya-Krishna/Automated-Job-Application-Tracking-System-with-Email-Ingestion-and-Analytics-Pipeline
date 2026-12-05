import { Redirect } from 'expo-router';
import { useState } from 'react';
import { Alert, FlatList, RefreshControl, StyleSheet, View } from 'react-native';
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
import { useAdminUserMutations, useAdminUsers } from '@/hooks/use-admin';
import { useAuth } from '@/hooks/use-auth';
import { useTheme } from '@/hooks/use-theme';
import type { AdminUserItem } from '@/services/admin';
import { ApiError } from '@/types/api';

const ROLE_FILTERS = [
  { label: 'All Roles', value: 'ALL' },
  { label: 'Users', value: 'user' },
  { label: 'Admins', value: 'admin' },
] as const;

const STATUS_FILTERS = [
  { label: 'All Statuses', value: 'ALL' },
  { label: 'Active', value: 'ACTIVE' },
  { label: 'Blocked', value: 'BLOCKED' },
] as const;

export default function AdminUsersScreen() {
  const { user: currentUser, isAdmin, can } = useAuth();
  const theme = useTheme();
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [actionError, setActionError] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch, isRefetching } = useAdminUsers({
    q: search.trim() || undefined,
    role: roleFilter === 'ALL' ? undefined : roleFilter,
    status: statusFilter === 'ALL' ? undefined : statusFilter,
    pageSize: 50,
  });
  const { block, unblock, setRole, remove } = useAdminUserMutations();

  if (!isAdmin || !can('adminUsers')) {
    return <Redirect href="/" />;
  }

  const users = data?.data ?? [];

  const handleToggleStatus = async (item: AdminUserItem) => {
    setActionError(null);
    try {
      if (item.status === 'BLOCKED') {
        await unblock.mutateAsync(item.id);
      } else {
        await block.mutateAsync(item.id);
      }
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Action failed.');
    }
  };

  const handleToggleRole = async (item: AdminUserItem) => {
    setActionError(null);
    const nextRole = item.role === 'admin' ? 'user' : 'admin';
    try {
      await setRole.mutateAsync({ id: item.id, role: nextRole });
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to update role.');
    }
  };

  const confirmDelete = (item: AdminUserItem) => {
    setActionError(null);
    Alert.alert('Delete account?', `Permanently delete ${item.name} (${item.email})?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await remove.mutateAsync(item.id);
          } catch (err) {
            setActionError(err instanceof ApiError ? err.message : 'Could not delete user.');
          }
        },
      },
    ]);
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader
          title="Users & Access"
          subtitle={
            data?.meta
              ? `${data.meta.totalUsers} users · ${data.meta.totalAdmins} admins · ${data.meta.blockedUsers} blocked`
              : 'Account status and role controls'
          }
        />

        <View style={styles.controls}>
          <SearchBar value={search} onChangeText={setSearch} placeholder="Search name or email..." />
          <FilterChips options={ROLE_FILTERS} value={roleFilter} onChange={setRoleFilter} label="Role filter" />
          <FilterChips options={STATUS_FILTERS} value={statusFilter} onChange={setStatusFilter} label="Status filter" />
          {actionError ? (
            <ThemedText type="small" themeColor="danger">
              {actionError}
            </ThemedText>
          ) : null}
        </View>

        {isLoading ? (
          <LoadingState label="Loading accounts..." />
        ) : isError ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : (
          <FlatList
            data={users}
            keyExtractor={(item) => String(item.id)}
            contentContainerStyle={styles.listContent}
            refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => void refetch()} />}
            ItemSeparatorComponent={() => <View style={{ height: Spacing.two }} />}
            renderItem={({ item }) => {
              const isSelf = item.id === currentUser?.id;
              const isBlocked = item.status === 'BLOCKED';
              return (
                <Card style={styles.card}>
                  <View style={styles.rowTop}>
                    <View style={{ flex: 1 }}>
                      <ThemedText type="headline">
                        {item.name}
                        {isSelf ? ' (You)' : ''}
                      </ThemedText>
                      <ThemedText type="small" themeColor="textSecondary">
                        {item.email}
                      </ThemedText>
                    </View>
                    <View style={styles.badges}>
                      <View
                        style={[
                          styles.pill,
                          { backgroundColor: item.role === 'admin' ? theme.accentSoft : theme.backgroundSelected },
                        ]}>
                        <ThemedText type="caption" style={{ color: item.role === 'admin' ? theme.accent : theme.tint }}>
                          {item.role.toUpperCase()}
                        </ThemedText>
                      </View>
                      <View
                        style={[
                          styles.pill,
                          { backgroundColor: isBlocked ? '#FEE2E2' : '#D1FAE5' },
                        ]}>
                        <ThemedText type="caption" style={{ color: isBlocked ? '#B91C1C' : '#047857' }}>
                          {item.status}
                        </ThemedText>
                      </View>
                    </View>
                  </View>

                  {!isSelf ? (
                    <View style={styles.actions}>
                      <Button
                        label={isBlocked ? 'Unblock' : 'Block'}
                        size="sm"
                        variant={isBlocked ? 'primary' : 'secondary'}
                        onPress={() => void handleToggleStatus(item)}
                      />
                      <Button
                        label={item.role === 'admin' ? 'Make User' : 'Make Admin'}
                        size="sm"
                        variant="ghost"
                        onPress={() => void handleToggleRole(item)}
                      />
                      <Button
                        label="Delete"
                        size="sm"
                        variant="danger"
                        onPress={() => confirmDelete(item)}
                      />
                    </View>
                  ) : null}
                </Card>
              );
            }}
            ListEmptyComponent={
              <EmptyState title="No matching accounts" subtitle="Try adjusting the search or status filter." />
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
  listContent: { flexGrow: 1, paddingHorizontal: Layout.gutter, paddingBottom: Spacing.five },
  card: { gap: Spacing.two },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: Spacing.two },
  badges: { gap: 4, alignItems: 'flex-end' },
  pill: { borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 3 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
});
