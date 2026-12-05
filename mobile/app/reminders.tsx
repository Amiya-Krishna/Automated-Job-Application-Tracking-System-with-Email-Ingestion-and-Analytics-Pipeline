import { Redirect } from 'expo-router';
import { useState } from 'react';
import { Alert, FlatList, RefreshControl, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { FilterChips } from '@/components/filter-chips';
import { FormTextInput } from '@/components/form-text-input';
import { LoadingState } from '@/components/loading-state';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/hooks/use-auth';
import { useReminderMutations, useReminders } from '@/hooks/use-reminders';
import { useTheme } from '@/hooks/use-theme';
import type { JobReminder, ReminderFilter } from '@/services/reminders';
import { ApiError } from '@/types/api';
import { formatDate } from '@/utils/format';

const FILTERS: { label: string; value: ReminderFilter }[] = [
  { label: 'All', value: 'all' },
  { label: 'Upcoming', value: 'upcoming' },
  { label: 'Overdue', value: 'overdue' },
  { label: 'Completed', value: 'completed' },
];

const TYPES = [
  { label: 'Follow-up', value: 'follow_up' },
  { label: 'Interview', value: 'interview' },
  { label: 'Deadline', value: 'deadline' },
  { label: 'Assessment', value: 'assessment' },
] as const;

export default function RemindersScreen() {
  const { isAdmin, can } = useAuth();
  const theme = useTheme();
  const [filter, setFilter] = useState<ReminderFilter>('all');
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [type, setType] = useState<string>('follow_up');
  const [dueDate, setDueDate] = useState(() => new Date(Date.now() + 86400000).toISOString().slice(0, 10));
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch, isRefetching } = useReminders({ filter });
  const { create, update, remove } = useReminderMutations();

  const onRefresh = () => {
    setNowMs(Date.now());
    void refetch();
  };

  if (isAdmin || !can('reminders')) {
    return <Redirect href="/" />;
  }

  const reminders = data?.data ?? [];
  const meta = data?.meta;

  const onCreate = async () => {
    setFormError(null);
    if (!title.trim()) {
      setFormError('Reminder title is required.');
      return;
    }
    const parsed = new Date(`${dueDate.trim()}T10:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) {
      setFormError('Enter due date as YYYY-MM-DD.');
      return;
    }
    try {
      await create.mutateAsync({
        title: title.trim(),
        type,
        dueAt: parsed.toISOString(),
        notes: notes.trim() || undefined,
      });
      setTitle('');
      setNotes('');
      setShowForm(false);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Failed to create reminder.');
    }
  };

  const toggleDone = async (item: JobReminder) => {
    try {
      await update.mutateAsync({ id: item.id, input: { completed: !item.completed } });
    } catch (err) {
      Alert.alert('Error', err instanceof ApiError ? err.message : 'Failed to update reminder.');
    }
  };

  const confirmDelete = (item: JobReminder) => {
    Alert.alert('Delete reminder?', item.title, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void remove.mutateAsync(item.id) },
    ]);
  };

  return (
    <ThemedView style={styles.container}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <ThemedText type="small" themeColor="textSecondary">
            {meta ? `${meta.upcoming} upcoming · ${meta.overdue} overdue · ${meta.completed} done` : 'Follow-up schedule'}
          </ThemedText>
        </View>
        <Button label={showForm ? 'Close' : '+ Reminder'} size="sm" onPress={() => setShowForm((s) => !s)} />
      </View>

      <View style={styles.chipsWrap}>
        <FilterChips options={FILTERS} value={filter} onChange={setFilter} label="Filter reminders" />
      </View>

      {showForm ? (
        <Card style={styles.formCard}>
          {formError ? (
            <ThemedText type="small" themeColor="danger">
              {formError}
            </ThemedText>
          ) : null}
          <FormTextInput label="Reminder Title" placeholder="Follow up with recruiter" value={title} onChangeText={setTitle} />
          <FilterChips options={TYPES} value={type} onChange={setType} label="Reminder type" />
          <FormTextInput label="Due Date (YYYY-MM-DD)" placeholder="2026-12-31" value={dueDate} onChangeText={setDueDate} />
          <FormTextInput label="Notes (optional)" placeholder="Email contact or preparation notes" value={notes} onChangeText={setNotes} />
          <Button label="Save Reminder" onPress={onCreate} loading={create.isPending} fullWidth />
        </Card>
      ) : null}

      {isLoading ? (
        <LoadingState label="Loading reminders..." />
      ) : isError ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : (
        <FlatList
          data={reminders}
          keyExtractor={(item) => String(item.id)}
          contentContainerStyle={styles.listContent}
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={onRefresh} />}
          ItemSeparatorComponent={() => <View style={{ height: Spacing.two }} />}
          renderItem={({ item }) => {
            const isOverdue = !item.completed && new Date(item.dueAt).getTime() < nowMs;
            return (
              <Card style={styles.card}>
                <View style={styles.cardTop}>
                  <View style={{ flex: 1 }}>
                    <ThemedText
                      type="headline"
                      style={item.completed ? { textDecorationLine: 'line-through', opacity: 0.6 } : undefined}>
                      {item.title}
                    </ThemedText>
                    <ThemedText type="caption" style={{ color: isOverdue ? theme.danger : theme.textSecondary }}>
                      Due {formatDate(item.dueAt)} · {item.type.replace(/_/g, ' ')}
                    </ThemedText>
                    {item.trackedJob ? (
                      <ThemedText type="small" themeColor="textSecondary">
                        {item.trackedJob.role} at {item.trackedJob.company}
                      </ThemedText>
                    ) : null}
                    {item.notes ? (
                      <ThemedText type="small" themeColor="textSecondary">
                        {item.notes}
                      </ThemedText>
                    ) : null}
                  </View>
                  <View
                    style={[
                      styles.badge,
                      {
                        backgroundColor: item.completed
                          ? '#D1FAE5'
                          : isOverdue
                            ? '#FEE2E2'
                            : theme.backgroundSelected,
                      },
                    ]}>
                    <ThemedText
                      type="caption"
                      style={{ color: item.completed ? '#047857' : isOverdue ? '#B91C1C' : theme.tint }}>
                      {item.completed ? 'Done' : isOverdue ? 'Overdue' : 'Scheduled'}
                    </ThemedText>
                  </View>
                </View>

                <View style={styles.actions}>
                  <Button
                    label={item.completed ? 'Reopen' : 'Complete'}
                    size="sm"
                    variant={item.completed ? 'secondary' : 'primary'}
                    onPress={() => void toggleDone(item)}
                  />
                  <Button label="Delete" size="sm" variant="danger" onPress={() => confirmDelete(item)} />
                </View>
              </Card>
            );
          }}
          ListEmptyComponent={
            <EmptyState
              title="No reminders yet"
              subtitle="Add follow-ups for interviews, recruiter emails, and application deadlines."
              actionLabel="+ Add Reminder"
              onActionPress={() => setShowForm(true)}
            />
          }
        />
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: Spacing.two, paddingTop: Spacing.two },
  headerRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Layout.gutter, gap: Spacing.two },
  chipsWrap: { paddingHorizontal: Layout.gutter },
  formCard: { marginHorizontal: Layout.gutter, gap: Spacing.two },
  listContent: { flexGrow: 1, paddingHorizontal: Layout.gutter, paddingBottom: Spacing.five },
  card: { gap: Spacing.two },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: Spacing.two },
  badge: { borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  actions: { flexDirection: 'row', gap: Spacing.two },
});
