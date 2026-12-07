import * as WebBrowser from 'expo-web-browser';
import { useQuery } from '@tanstack/react-query';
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
import { getGmailOpportunity, saveGmailOpportunity, trackGmailOpportunity } from '@/services/gmail';
import { ApiError } from '@/types/api';
import type { EngineJob, StructuredJobDetails } from '@/types/jobs';
import { formatDate, formatPercent } from '@/utils/format';

function SkillChips({ label, skills, tone }: { label: string; skills: string[]; tone: 'tint' | 'textSecondary' }) {
  const theme = useTheme();
  if (skills.length === 0) return null;

  return (
    <ThemedView style={styles.skillGroup}>
      <ThemedText type="smallBold" themeColor="textSecondary">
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

function BulletSection({ title, items }: { title: string; items: string[] }) {
  if (!items || items.length === 0) return null;
  return (
    <ThemedView type="backgroundElement" style={styles.sectionCard}>
      <ThemedText type="smallBold">{title}</ThemedText>
      <View style={styles.bulletList}>
        {items.map((item) => (
          <ThemedText key={item} type="small">
            • {item}
          </ThemedText>
        ))}
      </View>
    </ThemedView>
  );
}

function formatDeadlineDisplay(value?: string | null): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export default function JobDetailScreen() {
  const theme = useTheme();
  const { isAdmin, can, status } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();
  const rawId = String(id ?? '');
  const isGmailPreview = rawId.startsWith('gmail-');
  const gmailOppId = isGmailPreview ? Number(rawId.slice('gmail-'.length)) : NaN;
  const jobId = !isGmailPreview ? Number(rawId) : NaN;

  const engineQ = useJob(jobId);
  const gmailOppQ = useQuery({
    queryKey: ['gmail', 'opportunity', gmailOppId],
    queryFn: () => getGmailOpportunity(gmailOppId),
    enabled: status === 'authenticated' && isGmailPreview && Number.isFinite(gmailOppId),
  });

  const job: EngineJob | undefined = useMemo(() => {
    if (!isGmailPreview) return engineQ.data;
    const opp = gmailOppQ.data;
    if (!opp) return undefined;
    return {
      id: opp.engineJobId ?? opp.id,
      company_id: null,
      title: opp.title,
      normalized_title: opp.title.toLowerCase(),
      description: opp.structuredDetails?.overview || opp.emailSubject || '',
      location: opp.location,
      remote_type: opp.workArrangement,
      workArrangement: opp.workArrangement,
      job_type: opp.employmentType,
      employmentType: opp.employmentType,
      salary_text: opp.compensation,
      compensation: opp.compensation,
      skills: opp.skills,
      applicationDeadline: opp.applicationDeadline,
      applyUrl: opp.applyUrl || opp.originalUrl,
      structuredDetails: opp.structuredDetails ?? null,
      source_id: null,
      source_url: opp.applyUrl || opp.originalUrl || '',
      external_job_id: opp.gmailMessageId,
      canonical_job_id: null,
      status: opp.status,
      posted_at: opp.receivedAt,
      scraped_at: opp.receivedAt,
      content_hash: opp.fingerprint,
      companies: { name: opp.company },
      job_sources: opp.sourceName ? { name: opp.sourceName } : null,
      match_scores: [],
    };
  }, [isGmailPreview, engineQ.data, gmailOppQ.data]);

  const isLoading = isGmailPreview ? gmailOppQ.isLoading : engineQ.isLoading;
  const isError = isGmailPreview ? gmailOppQ.isError : engineQ.isError;
  const error = isGmailPreview ? gmailOppQ.error : engineQ.error;
  const refetch = isGmailPreview ? gmailOppQ.refetch : engineQ.refetch;

  const applications = useApplications();
  const applyMutation = useApplyToEngineJob();
  const trackMutation = useTrackEngineJob();
  const { isSaved, toggleSaved } = useSavedJobs();
  const notesQ = useJobNotes(!isAdmin && !isGmailPreview ? { jobId } : undefined);
  const noteMutations = useNoteMutations();
  const reminderMutations = useReminderMutations();
  const adminMutations = useAdminJobMutations();
  const [applyError, setApplyError] = useState<string | null>(null);
  const [noteInput, setNoteInput] = useState('');
  const [oppBusy, setOppBusy] = useState(false);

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

  const sd: StructuredJobDetails = job.structuredDetails ?? {};
  const jd = sd.jobDetails ?? {};
  const score = job.match_scores?.[0]?.score ?? null;
  const explanation = job.match_scores?.[0]?.explanation;
  const matchedSkills = Array.isArray(explanation?.matched_skills) ? explanation.matched_skills : [];
  const missingSkills = Array.isArray(explanation?.missing_skills) ? explanation.missing_skills : [];
  const postedDate = job.posted_at ? formatDate(job.posted_at) : null;
  const trackedRefId = alreadyTracked?.trackedJobId ?? job.trackedJob?.id ?? null;
  const bookmarked = !isGmailPreview && isSaved(jobId, job.isBookmarked);

  const requiredSkills = Array.isArray(sd.requiredSkills) && sd.requiredSkills.length
    ? sd.requiredSkills
    : Array.isArray(job.skills)
      ? job.skills
      : [];
  const qualifications = Array.isArray(sd.qualificationsAndEligibility) ? sd.qualificationsAndEligibility : [];
  const responsibilities = Array.isArray(sd.responsibilities) ? sd.responsibilities : [];
  const requiredDocuments = Array.isArray(sd.requiredDocuments) ? sd.requiredDocuments : [];
  const benefitsAndPerks = Array.isArray(sd.benefitsAndPerks) ? sd.benefitsAndPerks : [];
  const workArrangement = sd.workArrangement ?? job.workArrangement ?? job.remote_type ?? null;
  const compensation = sd.compensation ?? job.compensation ?? job.salary_text ?? job.salaryText ?? null;
  const additionalInformation = Array.isArray(sd.additionalInformation) ? sd.additionalInformation : [];
  const employmentType = jd.employmentType ?? job.employmentType ?? job.job_type ?? job.jobType ?? null;
  const levelText = jd.experienceLevel ?? job.experience_level ?? job.experienceLevel ?? null;
  const deadlineText = formatDeadlineDisplay(job.applicationDeadline ?? jd.applicationDeadline);
  const overviewText = sd.overview || (!responsibilities.length && !qualifications.length ? job.description : null);

  const overviewMeta = [
    employmentType ? `Type: ${employmentType}` : null,
    levelText ? `Level: ${levelText}` : null,
    jd.duration ? `Duration: ${jd.duration}` : null,
    jd.openings ? `Openings: ${jd.openings}` : null,
    jd.department ? `Department: ${jd.department}` : null,
    jd.location || job.location ? `Location: ${jd.location || job.location}` : null,
    deadlineText ? `Deadline: ${deadlineText}` : null,
    postedDate ? `Posted: ${postedDate}` : null,
  ].filter(Boolean) as string[];

  const externalApplyUrl =
    job.applyUrl && /^https?:\/\//i.test(job.applyUrl)
      ? job.applyUrl
      : job.source_url && /^https?:\/\//i.test(job.source_url)
        ? job.source_url
        : null;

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
          Alert.alert('Application queued', 'Check the Applications tab shortly.');
          router.back();
        }
      },
      onError: (err) => setApplyError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.'),
    });
  };

  const handleSaveGmailOpp = async () => {
    if (!Number.isFinite(gmailOppId)) return;
    setOppBusy(true);
    try {
      await saveGmailOpportunity(gmailOppId);
      Alert.alert('Saved', 'Job added to Saved Jobs.');
      await gmailOppQ.refetch();
    } catch (err) {
      Alert.alert('Save failed', err instanceof ApiError ? err.message : 'Unable to save opportunity.');
    } finally {
      setOppBusy(false);
    }
  };

  const handleTrackGmailOpp = async () => {
    if (!Number.isFinite(gmailOppId)) return;
    setOppBusy(true);
    try {
      await trackGmailOpportunity(gmailOppId, 'Interested');
      Alert.alert('Tracked', 'Added to your job tracker.');
      await gmailOppQ.refetch();
    } catch (err) {
      Alert.alert('Track failed', err instanceof ApiError ? err.message : 'Unable to track opportunity.');
    } finally {
      setOppBusy(false);
    }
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
              <ThemedText type="smallBold" themeColor="textSecondary">
                {job.companies?.name ?? 'Unknown company'}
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

          {[workArrangement, employmentType, compensation].filter(Boolean).length > 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              {[workArrangement, employmentType, compensation].filter(Boolean).join(' · ')}
            </ThemedText>
          ) : null}

          {applyError ? (
            <ThemedView style={[styles.errorBanner, { borderColor: theme.danger }]}>
              <ThemedText type="small" themeColor="danger">
                {applyError}
              </ThemedText>
            </ThemedView>
          ) : null}

          {externalApplyUrl ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => WebBrowser.openBrowserAsync(externalApplyUrl)}
              style={[styles.primaryButton, { backgroundColor: theme.tint }]}>
              <ThemedText type="smallBold" style={styles.primaryButtonText}>
                Apply Now (External) ↗
              </ThemedText>
            </Pressable>
          ) : null}

          {isGmailPreview ? (
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button
                label={gmailOppQ.data?.status === 'saved' ? 'Saved ★' : 'Save Job ☆'}
                variant="secondary"
                grow
                loading={oppBusy}
                onPress={() => void handleSaveGmailOpp()}
              />
              {!isAdmin ? (
                <Button
                  label={gmailOppQ.data?.status === 'applied' ? 'Tracked' : 'Track Job'}
                  variant="secondary"
                  grow
                  loading={oppBusy}
                  onPress={() => void handleTrackGmailOpp()}
                />
              ) : null}
            </View>
          ) : isAdmin ? (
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
                  style={[styles.primaryButton, { backgroundColor: theme.backgroundSelected, borderWidth: 1, borderColor: theme.tint }]}>
                  <ThemedText type="smallBold" themeColor="tint">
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

          {!isAdmin && (matchedSkills.length > 0 || missingSkills.length > 0) ? (
            <ThemedView type="backgroundElement" style={styles.sectionCard}>
              <ThemedText type="smallBold">Why this match</ThemedText>
              <SkillChips label="Skills you have" skills={matchedSkills} tone="tint" />
              <SkillChips label="Skills in the posting you don't list" skills={missingSkills} tone="textSecondary" />
            </ThemedView>
          ) : null}

          {/* 1. Overview */}
          {(overviewText || overviewMeta.length > 0) ? (
            <ThemedView type="backgroundElement" style={styles.sectionCard}>
              <ThemedText type="smallBold">Overview</ThemedText>
              {overviewMeta.map((line) => (
                <ThemedText key={line} type="caption" themeColor="textSecondary">
                  {line}
                </ThemedText>
              ))}
              {overviewText ? <ThemedText type="small">{overviewText}</ThemedText> : null}
            </ThemedView>
          ) : null}

          {/* 2. Required Skills */}
          {requiredSkills.length > 0 ? (
            <SkillChips label="Required Skills" skills={requiredSkills} tone="tint" />
          ) : null}

          {/* 3. Qualifications and Eligibility */}
          <BulletSection title="Qualifications and Eligibility" items={qualifications} />

          {/* 4. Responsibilities */}
          <BulletSection title="Responsibilities" items={responsibilities} />

          {/* 5. Required Documents */}
          {requiredDocuments.length > 0 ? (
            <SkillChips label="Required Documents" skills={requiredDocuments} tone="textSecondary" />
          ) : null}

          {/* 6. Benefits and Perks */}
          {benefitsAndPerks.length > 0 ? (
            <SkillChips label="Benefits and Perks" skills={benefitsAndPerks} tone="textSecondary" />
          ) : null}

          {/* 7. Work Arrangement */}
          {workArrangement ? (
            <ThemedView type="backgroundElement" style={styles.sectionCard}>
              <ThemedText type="smallBold">Work Arrangement</ThemedText>
              <ThemedText type="small">{workArrangement}</ThemedText>
            </ThemedView>
          ) : null}

          {/* 8. Compensation */}
          {compensation ? (
            <ThemedView type="backgroundElement" style={styles.sectionCard}>
              <ThemedText type="smallBold">Compensation</ThemedText>
              <ThemedText type="smallBold" themeColor="tint">{compensation}</ThemedText>
            </ThemedView>
          ) : null}

          {/* 9. Additional Information */}
          <BulletSection title="Additional Information" items={additionalInformation} />

          {!isAdmin && !isGmailPreview && can('jobNotes') ? (
            <ThemedView type="backgroundElement" style={styles.sectionCard}>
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
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safeArea: { flex: 1 },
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
  sectionCard: {
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.two,
  },
  bulletList: {
    gap: 6,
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
});
