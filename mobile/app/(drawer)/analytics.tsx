import { Redirect, router } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BarChart } from '@/components/charts/bar-chart';
import { DonutChart } from '@/components/charts/donut-chart';
import { EmptyState } from '@/components/empty-state';
import { ErrorState } from '@/components/error-state';
import { LoadingState } from '@/components/loading-state';
import { ScreenHeader } from '@/components/screen-header';
import { SectionHeader } from '@/components/section-header';
import { StatCard } from '@/components/stat-card';
import { STATUS_COLORS } from '@/components/status-badge';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/hooks/use-auth';
import { useAnalyticsSummary, useFunnel } from '@/hooks/use-analytics';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';
import type { FunnelData } from '@/types/analytics';
import { formatPercent } from '@/utils/format';

const RANGE_OPTIONS = [7, 30, 90] as const;

const FUNNEL_STAGES: { key: keyof FunnelData; label: string; shortLabel: string }[] = [
  { key: 'matched', label: 'Matched to you (70%+)', shortLabel: 'Matched' },
  { key: 'applied', label: 'Applied', shortLabel: 'Applied' },
  { key: 'interview', label: 'Interviews', shortLabel: 'Interview' },
  { key: 'offer', label: 'Offers', shortLabel: 'Offer' },
];

function ConversionBar({ label, pct, tint, border }: { label: string; pct: string | number | null; tint: string; border: string }) {
  const value = typeof pct === 'number' ? pct : pct !== null ? parseFloat(pct) : null;
  const width = value !== null && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;

  return (
    <ThemedView style={styles.conversionRow}>
      <ThemedView style={styles.conversionLabelRow}>
        <ThemedText type="small" themeColor="textSecondary" style={styles.flexLabel}>
          {label}
        </ThemedText>
        <ThemedText type="smallBold">{formatPercent(pct)}</ThemedText>
      </ThemedView>
      <View style={[styles.track, { backgroundColor: border }]}>
        <View style={[styles.trackFill, { width: `${width}%`, backgroundColor: tint }]} />
      </View>
    </ThemedView>
  );
}

export default function AnalyticsScreen() {
  const { isAdmin, can } = useAuth();
  if (isAdmin || !can('personalAnalytics')) return <Redirect href="/" />;
  return <AnalyticsScreenContent />;
}

function AnalyticsScreenContent() {
  const theme = useTheme();
  const scheme = useColorScheme();
  const isDark = scheme === 'dark';
  const { width: windowWidth } = useWindowDimensions();
  const isNarrow = windowWidth < 360;
  const [rangeDays, setRangeDays] = useState<number>(30);

  const summary = useAnalyticsSummary(rangeDays);
  const funnel = useFunnel();

  const hasAnyData = Boolean(summary.data) || Boolean(funnel.data);
  const isInitialLoading = !hasAnyData && (summary.isLoading || funnel.isLoading);
  const isTotalFailure = !hasAnyData && (summary.isError || funnel.isError);
  const isRefetching = summary.isRefetching || funnel.isRefetching;

  const refetchAll = () => {
    void summary.refetch();
    void funnel.refetch();
  };

  const counts = summary.data?.counts;
  const rejected = counts ? Math.max(0, counts.responses - counts.interviews - counts.offers) : null;
  const funnelMax = funnel.data?.matched ?? 0;

  const interviewColor = (isDark ? STATUS_COLORS.Interview.dark : STATUS_COLORS.Interview.light)[1];
  const offerColor = (isDark ? STATUS_COLORS.Offer.dark : STATUS_COLORS.Offer.light)[1];
  const rejectedColor = (isDark ? STATUS_COLORS.Rejected.dark : STATUS_COLORS.Rejected.light)[1];

  const funnelChartData = funnel.data
    ? FUNNEL_STAGES.map((stage) => ({
        label: stage.shortLabel,
        value: Number(funnel.data?.[stage.key]) || 0,
      }))
    : [];

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScreenHeader title="Analytics" />

        {isInitialLoading ? (
          <LoadingState label="Loading your analytics…" />
        ) : isTotalFailure ? (
          <ErrorState error={summary.error ?? funnel.error} onRetry={refetchAll} />
        ) : (
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            refreshControl={
              <RefreshControl refreshing={isRefetching} onRefresh={refetchAll} tintColor={theme.tint} />
            }>
            <ThemedView style={styles.rangeRow}>
              {RANGE_OPTIONS.map((days) => {
                const selected = days === rangeDays;
                return (
                  <Pressable
                    key={days}
                    accessibilityRole="button"
                    onPress={() => setRangeDays(days)}
                    style={[
                      styles.rangeChip,
                      {
                        borderColor: selected ? theme.tint : theme.border,
                        backgroundColor: selected ? theme.tint : 'transparent',
                      },
                    ]}>
                    <ThemedText type="small" style={selected ? styles.rangeChipTextSelected : undefined}>
                      {`${days}d`}
                    </ThemedText>
                  </Pressable>
                );
              })}
            </ThemedView>

            <ThemedView style={styles.section}>
              <SectionHeader title={`Last ${rangeDays} days`} />
              {summary.data ? (
                <>
                  {summary.data.totalApplications === 0 ? (
                    <EmptyState
                      title="No applications in this window"
                      subtitle="Try a longer range, or start applying — matched jobs are waiting on the Jobs tab."
                      actionLabel="Browse jobs"
                      onActionPress={() => router.navigate('/jobs')}
                    />
                  ) : (
                    <ThemedView style={styles.statGrid}>
                      <StatCard label="Applications" value={summary.data.totalApplications} />
                      <StatCard label="Response rate" value={formatPercent(summary.data.responseRatePct)} />
                      <StatCard label="Interviews" value={summary.data.counts.interviews} />
                      <StatCard label="Offers" value={summary.data.counts.offers} />
                      <StatCard label="Rejected" value={rejected ?? 0} />
                    </ThemedView>
                  )}
                </>
              ) : summary.isLoading ? (
                <LoadingState label="Loading summary…" />
              ) : summary.isError ? (
                <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />
              ) : null}
            </ThemedView>

            {summary.data && summary.data.totalApplications > 0 ? (
              <ThemedView style={styles.section}>
                <SectionHeader title="Conversion" />
                <ThemedView type="backgroundElement" style={styles.card}>
                  <ConversionBar
                    label="Applied → Interview"
                    pct={summary.data.conversionRate.appliedToInterviewPct}
                    tint={theme.tint}
                    border={theme.border}
                  />
                  <ConversionBar
                    label="Interview → Offer"
                    pct={summary.data.conversionRate.interviewToOfferPct}
                    tint={theme.tint}
                    border={theme.border}
                  />
                  <ConversionBar
                    label="Applied → Offer"
                    pct={summary.data.conversionRate.appliedToOfferPct}
                    tint={theme.tint}
                    border={theme.border}
                  />
                </ThemedView>
              </ThemedView>
            ) : null}

            {counts && counts.responses > 0 && rejected !== null ? (
              <ThemedView style={styles.section}>
                <SectionHeader title="Outcome breakdown" />
                <ThemedView type="backgroundElement" style={styles.card}>
                  <ThemedText type="small" themeColor="textSecondary" style={styles.outcomeCaption}>
                    Of {counts.responses} application{counts.responses === 1 ? '' : 's'} with an outcome
                  </ThemedText>
                  <DonutChart
                    size={isNarrow ? 112 : 132}
                    strokeWidth={isNarrow ? 14 : 18}
                    title="Application outcomes"
                    segments={[
                      { label: 'Interview', value: counts.interviews, color: interviewColor },
                      { label: 'Offer', value: counts.offers, color: offerColor },
                      { label: 'Rejected', value: rejected, color: rejectedColor },
                    ]}
                  />
                </ThemedView>
              </ThemedView>
            ) : null}

            <ThemedView style={styles.section}>
              <SectionHeader title="Funnel" />
              {funnel.data ? (
                <ThemedView type="backgroundElement" style={styles.card}>
                  <BarChart
                    data={funnelChartData}
                    height={isNarrow ? 148 : 168}
                    title="Application funnel stages"
                  />
                  {FUNNEL_STAGES.map((stage) => {
                    const value = funnel.data![stage.key];
                    const widthPct = funnelMax > 0 ? Math.max(value > 0 ? 4 : 0, (value / funnelMax) * 100) : 0;
                    return (
                      <ThemedView key={stage.key} style={styles.funnelRow}>
                        <ThemedView style={styles.conversionLabelRow}>
                          <ThemedText type="small" themeColor="textSecondary" style={styles.flexLabel}>
                            {stage.label}
                          </ThemedText>
                          <ThemedText type="smallBold">{value}</ThemedText>
                        </ThemedView>
                        <View style={[styles.track, { backgroundColor: theme.border }]}>
                          <View style={[styles.trackFill, { width: `${widthPct}%`, backgroundColor: theme.tint }]} />
                        </View>
                      </ThemedView>
                    );
                  })}
                </ThemedView>
              ) : funnel.isLoading ? (
                <LoadingState label="Loading funnel…" />
              ) : funnel.isError ? (
                <ErrorState error={funnel.error} onRetry={() => void funnel.refetch()} />
              ) : null}
            </ThemedView>
          </ScrollView>
        )}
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
    gap: Spacing.three,
  },
  scrollContent: {
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.six,
    gap: Spacing.four,
  },
  rangeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  rangeChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.half,
    minHeight: 40,
    justifyContent: 'center',
  },
  rangeChipTextSelected: {
    color: '#ffffff',
  },
  section: {
    gap: Spacing.three,
    backgroundColor: 'transparent',
  },
  statGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  card: {
    borderRadius: Spacing.three,
    padding: Spacing.three,
    gap: Spacing.three,
    overflow: 'hidden',
  },
  conversionRow: {
    gap: Spacing.half,
    backgroundColor: 'transparent',
  },
  conversionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    backgroundColor: 'transparent',
  },
  flexLabel: {
    flex: 1,
    flexShrink: 1,
  },
  track: {
    height: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
  trackFill: {
    height: '100%',
    borderRadius: 999,
  },
  outcomeCaption: {
    marginBottom: Spacing.half,
  },
  funnelRow: {
    gap: Spacing.half,
    backgroundColor: 'transparent',
  },
});
