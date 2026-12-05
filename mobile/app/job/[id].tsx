import * as WebBrowser from 'expo-web-browser';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { ErrorState } from '@/components/error-state';
import { LoadingState } from '@/components/loading-state';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useAdminJobMutations } from '@/hooks/use-admin';
import { useApplications, useApplyToEngineJob, useTrackEngineJob } from '@/hooks/use-applications';
import { useAuth } from '@/hooks/use-auth';
import { useJob } from '@/hooks/use-jobs';
import { useJobNotes, useNoteMutations } from '@/hooks/use-notes';
import { useReminderMutations } from '@/hooks/use-reminders';
import { useSavedJobs } from '@/hooks/use-saved-jobs';
import { useTheme } from '@/hooks/use-theme';
import { ApiError } from '@/types/api';
import { formatDate, formatPercent } from '@/utils/format';

function SkillChips({ label, skills, tone }: { label: string; skills: string[]; tone: 'tint' | 'textSecondary' }) {
  const theme = useTheme();
  if (skills.length === 0) return null;

  return (
    <ThemedView style={styles.skillGroup}>
      <ThemedText type="small" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedView style={styles.skillRow}>
        {skills.map((skill) => (
          <View
            key={skill}
            style={[
              styles.skillChip,
              { borderColor: tone === 'tint' ? theme.tint : theme.border },
            ]}>
            <ThemedText type="small" themeColor={tone === 'tint' ? 'tint' : 'textSecondary'}>
              {skill}
            </ThemedText>
          </View>
        ))}
      </ThemedView>
    </ThemedView>
  );
}

export default function JobDetailScreen() {
  const theme = useTheme();
  const { isAdmin, can } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();
  const jobId = Number(id);

  const { data: job, isLoading, isError, error, refetch } = useJob(jobId);
  const applications = useApplications();
  const applyMutation = useApplyToEngineJob();
  const trackMutation = useTrackEngineJob();
  const { isSaved, toggleSaved } = useSavedJobs();
  const notesQ = useJobNotes(!isAdmin ? { jobId } : undefined);
  const noteMutations = useNoteMutations();
  const reminderMutations = useReminderMutations();
  const adminMutations = useAdminJobMutations();
  const [applyError, setApplyError] = useState<string | null>(null);
  const [noteInput, setNoteInput] = useState('');

  // Cross-references the already-fetched applications list to avoid
  // re-queuing a job the user already applied to from this screen.
  const alreadyTracked = useMemo(
    () => applications.data?.find((item) => item.engineJobId === String(jobId)) ?? null,
    [applications.data, jobId],
  );

  if (isLoading) {
    return <LoadingState label="Loading job…" />;
  }
  if (isError) {
    return <ErrorState error={error} onRetry={refetch} />;
  }
  if (!job) {
    return (
      <ThemedView style={styles.notFoundContainer}>
        <ThemedText type="smallBold">Job not found</ThemedText>
      </ThemedView>
    );
  }

  const score = job.match_scores?.[0]?.score ?? null;
  const explanation = job.match_scores?.[0]?.explanation;
  const matchedSkills = Array.isArray(explanation?.matched_skills) ? explanation.matched_skills : [];
  const missingSkills = Array.isArray(explanation?.missing_skills) ? explanation.missing_skills : [];
  const sourceName = job.job_sources?.name ?? undefined;
  const postedDate = job.posted_at ? formatDate(job.posted_at) : null;
  const trackedRefId = alreadyTracked?.trackedJobId ?? job.trackedJob?.id ?? null;
  const bookmarked = isSaved(jobId, job.isBookmarked);
  const salaryText = job.salary_text ?? job.salaryText;
  const levelText = job.experience_level ?? job.experienceLevel;
  const typeText = job.job_type ?? job.jobType;
  const jobSkills = Array.isArray(job.skills) ? job.skills : [];

  const handleAddNote = async () => {
    if (!noteInput.trim()) return;
    try {
      await noteMutations.create.mutateAsync({ jobId, category: 'general', content: noteInput.trim() });
      setNoteInput('');
    } catch (err) {
      Alert.alert('Note error', err instanceof ApiError ? err.message : 'Unable to save note.');
    }
  };

  const handleQuickReminder = async () => {
    try {
      const tomorrow = new Date(Date.now() + 86400000).toISOString();
      await reminderMutations.create.mutateAsync({
        jobId,
        title: `Follow up: ${job.title}`,
        type: 'follow_up',
        dueAt: tomorrow,
      });
      Alert.alert('Reminder scheduled', 'Added a follow-up reminder for tomorrow.');
    } catch (err) {
      Alert.alert('Reminder error', err instanceof ApiError ? err.message : 'Unable to schedule reminder.');
    }
  };

  const handleDeleteAdminJob = () => {
    Alert.alert('Delete job from catalog?', `Remove "${job.title}" permanently?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await adminMutations.remove.mutateAsync(jobId);
            router.back();
          } catch (err) {
            Alert.alert('Delete failed', err instanceof ApiError ? err.message : 'Could not delete job.');
          }
        },
      },
    ]);
  };

  const runApply = () => {
    setApplyError(null);
    applyMutation.mutate(jobId, {
      onSuccess: (result) => {
        if (result.trackedJobId) {
          router.replace({ pathname: '/application/[id]', params: { id: String(result.trackedJobId) } });
        } else {
          // Extremely unlikely per applyRoutes.js (it always creates or
          // updates a TrackedJob before responding), but handled rather
          // than assumed away — see POST /:jobId's `trackedJobId: trackedJob?.id ?? null`.
          Alert.alert('Application queued', 'Check the Applications tab shortly.');
          router.back();
        }
      },
      onError: (err) => setApplyError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'),
    });
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['bottom']}>
        <ScrollView contentContainerStyle={styles.content}>
          <ThemedView style={styles.header}>
            <ThemedView style={styles.titleBlock}>
              <ThemedText type="default" style={styles.jobTitle}>
                {job.title}
              </ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {job.companies?.name ?? 'Unknown company'}
                {job.location ? ` · ${job.location}` : ''}
              </ThemedText>
            </ThemedView>
            {score !== null ? (
              <ThemedView style={[styles.scorePill, { backgroundColor: theme.tint }]}>
                <ThemedText type="small" style={styles.scoreText}>
                  {formatPercent(score)}
                </ThemedText>
              </ThemedView>
            ) : null}
          </ThemedView>

          {((!isAdmin && job.visibility) || job.remote_type || levelText || typeText || sourceName || postedDate) ? (
            <ThemedText type="small" themeColor="textSecondary">
              {[
                !isAdmin && job.visibility ? (job.visibility === 'GLOBAL' ? 'Global Job' : 'Personal Job') : null,
                job.remote_type,
                levelText,
                typeText,
                sourceName,
                postedDate ? `Posted ${postedDate}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </ThemedText>
          ) : null}

          {salaryText ? (
            <ThemedText type="smallBold" themeColor="tint">
              Compensation: {salaryText}
            </ThemedText>
          ) : null}

          {applyError ? (
            <ThemedView style={[styles.errorBanner, { borderColor: theme.danger }]}>
              <ThemedText type="small" themeColor="danger">
                {applyError}
              </ThemedText>
            </ThemedView>
          ) : null}

          {isAdmin ? (
            can('adminJobs') ? (
              <Button
                label="Remove from System Catalog"
                variant="danger"
                loading={adminMutations.remove.isPending}
                onPress={handleDeleteAdminJob}
                fullWidth
              />
            ) : null
          ) : (
            <>
              {trackedRefId ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    router.push({
                      pathname: '/application/[id]',
                      params: { id: String(trackedRefId) },
                    })
                  }
                  style={[styles.primaryButton, { backgroundColor: theme.tint }]}>
                  <ThemedText type="smallBold" style={styles.primaryButtonText}>
                    {alreadyTracked?.status || job.trackedJob?.status || 'Tracked'} · View in Tracker
                  </ThemedText>
                </Pressable>
              ) : (
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <Button
                    label="Track Job"
                    grow
                    loading={trackMutation.isPending}
                    onPress={() =>
                      void trackMutation
                        .mutateAsync({ jobId, input: { status: 'Interested' } })
                        .then(() => Alert.alert('Added to Job Tracker'))
                        .catch((err) => setApplyError(err instanceof ApiError ? err.message : 'Unable to track job.'))
                    }
                  />
                  <Button
                    label={applyMutation.isPending ? 'Applying…' : 'Queue Apply'}
                    variant="secondary"
                    grow
                    disabled={applyMutation.isPending}
                    onPress={runApply}
                  />
                </View>
              )}

              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Button
                  label={bookmarked ? 'Saved ★' : 'Bookmark ☆'}
                  variant="secondary"
                  grow
                  onPress={() => void toggleSaved({ ...job, isBookmarked: bookmarked })}
                />
                {can('reminders') ? (
                  <Button
                    label="Remind Tomorrow"
                    variant="secondary"
                    grow
                    loading={reminderMutations.create.isPending}
                    onPress={() => void handleQuickReminder()}
                  />
                ) : null}
              </View>

              {can('resumeTailoring') ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.push({ pathname: '/tailor', params: { jobKey: `engine-${jobId}` } })}
                  style={[styles.primaryButton, { borderColor: theme.tint, borderWidth: 1 }]}>
                  <ThemedText type="smallBold" themeColor="tint">
                    Tailor Resume
                  </ThemedText>
                </Pressable>
              ) : null}
            </>
          )}

          {job.source_url ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => WebBrowser.openBrowserAsync(job.source_url)}
              style={styles.linkRow}>
              <ThemedText type="linkPrimary">View original posting ↗</ThemedText>
            </Pressable>
          ) : null}

          {!isAdmin && (matchedSkills.length > 0 || missingSkills.length > 0) ? (
            <ThemedView type="backgroundElement" style={styles.matchSection}>
              <ThemedText type="smallBold">Why this match</ThemedText>
              <SkillChips label="Skills you have" skills={matchedSkills} tone="tint" />
              <SkillChips label="Skills in the posting you don't list" skills={missingSkills} tone="textSecondary" />
            </ThemedView>
          ) : null}

          {jobSkills.length > 0 ? <SkillChips label="Extracted skills" skills={jobSkills} tone="textSecondary" /> : null}

          {!isAdmin && can('jobNotes') ? (
            <ThemedView type="backgroundElement" style={styles.matchSection}>
              <ThemedText type="smallBold">Private Job Notes</ThemedText>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <TextInput
                  value={noteInput}
                  onChangeText={setNoteInput}
                  placeholder="Add prep note or key takeaway..."
                  placeholderTextColor={theme.textSecondary}
                  style={{
                    flex: 1,
                    borderWidth: 1,
                    borderColor: theme.border,
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    color: theme.text,
                  }}
                />
                <Button label="Save" size="sm" onPress={() => void handleAddNote()} loading={noteMutations.create.isPending} />
              </View>
              {(notesQ.data ?? []).map((note) => (
                <View key={note.id} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <ThemedText type="small" style={{ flex: 1 }}>
                    • {note.content}
                  </ThemedText>
                  <Button
                    label="Delete"
                    size="sm"
                    variant="ghost"
                    onPress={() => void noteMutations.remove.mutateAsync(note.id)}
                  />
                </View>
              ))}
            </ThemedView>
          ) : null}

          <ThemedView style={styles.descriptionBlock}>
            <ThemedText type="smallBold">Description</ThemedText>
            <ThemedText type="default">{job.description}</ThemedText>
          </ThemedView>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
  },
  content: {
    padding: Spacing.four,
    gap: Spacing.three,
  },
  notFoundContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  titleBlock: {
    flex: 1,
    gap: Spacing.half,
    backgroundColor: 'transparent',
  },
  jobTitle: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
  },
  scorePill: {
    borderRadius: 999,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
  },
  scoreText: {
    color: '#ffffff',
    fontWeight: '700',
    fontSize: 12,
  },
  errorBanner: {
    borderWidth: 1,
    borderRadius: Spacing.two,
    padding: Spacing.three,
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
  linkRow: {
    minHeight: 44,
    justifyContent: 'center',
  },
  matchSection: {
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  skillGroup: {
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  skillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  skillChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.half,
  },
  descriptionBlock: {
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
});
