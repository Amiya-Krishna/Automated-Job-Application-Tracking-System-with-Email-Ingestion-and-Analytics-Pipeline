import { memo } from 'react';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { StatusBadge } from '@/components/status-badge';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { EngineJob } from '@/types/jobs';
import { formatPercent } from '@/utils/format';

interface JobCardProps {
  item: EngineJob;
  /** Display name for item.source_id, if resolved via useSourceNameById(). */
  sourceName?: string;
  /** This job's tracked application status (e.g. "Applied"), if the user has already applied. */
  appliedStatus?: string;
  /** Bookmark state, from hooks/use-saved-jobs.ts. */
  isSaved?: boolean;
  onToggleSaved?: () => void;
  onQuickTrack?: () => void;
}

export const JobCard = memo(function JobCard({
  item,
  sourceName,
  appliedStatus,
  isSaved,
  onToggleSaved,
  onQuickTrack,
}: JobCardProps) {
  const theme = useTheme();
  const score = item.match_scores?.[0]?.score ?? null;
  const resolvedStatus = appliedStatus ?? item.trackedJob?.status ?? undefined;
  const isGlobal = item.visibility === 'GLOBAL';
  const metaParts = [
    item.remote_type ?? item.remoteType,
    item.experience_level ?? item.experienceLevel,
    item.job_type ?? item.jobType,
    sourceName,
  ].filter(Boolean);
  const salary = item.salary_text ?? item.salaryText;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.title}${item.companies?.name ? ` at ${item.companies.name}` : ''}${score != null ? `, match ${formatPercent(score)}` : ''}`}
      onPress={() => router.push({ pathname: '/job/[id]', params: { id: String(item.id) } })}>
      <ThemedView type="backgroundElement" style={styles.card}>
        <View style={styles.header}>
          <ThemedView style={styles.titleBlock}>
            <ThemedText type="smallBold" numberOfLines={2}>
              {item.title}
            </ThemedText>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
              {item.companies?.name ?? 'Unknown company'}
              {item.location ? ` · ${item.location}` : ''}
            </ThemedText>
          </ThemedView>
          <ThemedView style={styles.headerActions}>
            {score !== null ? (
              <View style={[styles.scorePill, { backgroundColor: theme.tint }]}>
                <ThemedText type="small" style={styles.scoreText}>
                  {formatPercent(score)}
                </ThemedText>
              </View>
            ) : null}
            {onToggleSaved ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={isSaved ? 'Remove from saved jobs' : 'Save job'}
                accessibilityState={{ selected: isSaved }}
                hitSlop={12}
                onPress={(e) => {
                  e.stopPropagation();
                  onToggleSaved();
                }}
                style={styles.bookmarkButton}>
                <ThemedText type="default" themeColor={isSaved ? 'tint' : 'textSecondary'}>
                  {isSaved ? '★' : '☆'}
                </ThemedText>
              </Pressable>
            ) : null}
          </ThemedView>
        </View>

        {metaParts.length > 0 || item.visibility ? (
          <ThemedText type="small" themeColor="textSecondary">
            {[item.visibility ? (isGlobal ? 'Global Job' : 'Personal Job') : null, ...metaParts].filter(Boolean).join(' · ')}
          </ThemedText>
        ) : null}

        {salary ? (
          <ThemedText type="caption" themeColor="tint">
            {salary}
          </ThemedText>
        ) : null}

        {resolvedStatus || onQuickTrack ? (
          <View style={styles.appliedRow}>
            {resolvedStatus ? <StatusBadge status={resolvedStatus} /> : <View />}
            {!resolvedStatus && onQuickTrack ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Track job"
                hitSlop={8}
                onPress={(e) => {
                  e.stopPropagation();
                  onQuickTrack();
                }}
                style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: theme.backgroundSelected }}>
                <ThemedText type="caption" themeColor="tint">
                  + Track
                </ThemedText>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </ThemedView>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: {
    borderRadius: 22,
    padding: 16,
    gap: Spacing.two,
    minHeight: 112,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E7EAF0',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  titleBlock: {
    flex: 1,
    gap: Spacing.half,
    backgroundColor: 'transparent',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  bookmarkButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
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
  appliedRow: {
    flexDirection: 'row',
  },
});
