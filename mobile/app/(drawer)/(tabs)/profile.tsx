import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { ErrorState } from '@/components/error-state';
import { FormTextInput } from '@/components/form-text-input';
import { LoadingState } from '@/components/loading-state';
import { ScreenHeader } from '@/components/screen-header';
import { SectionHeader } from '@/components/section-header';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useAdminProfile, useUpdateAdminProfile } from '@/hooks/use-admin';
import { useAuth } from '@/hooks/use-auth';
import { useGmailStatus } from '@/hooks/use-gmail-status';
import { useProfile } from '@/hooks/use-profile';
import { useResumes } from '@/hooks/use-resume';
import { useTheme } from '@/hooks/use-theme';
import { ApiError } from '@/types/api';
import { formatDate } from '@/utils/format';

export default function ProfileTabScreen() {
  const { isAdmin } = useAuth();
  return isAdmin ? <AdminProfileView /> : <UserProfileView />;
}

function AdminProfileView() {
  const theme = useTheme();
  const { user, logout } = useAuth();
  const adminProfileQ = useAdminProfile();
  const updateProfile = useUpdateAdminProfile();
  const gmail = useGmailStatus();

  const [draftName, setDraftName] = useState<string | null>(null);
  const [draftEmail, setDraftEmail] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  if (adminProfileQ.isLoading) {
    return <LoadingState label="Loading admin profile…" />;
  }
  if (adminProfileQ.isError) {
    return <ErrorState error={adminProfileQ.error} onRetry={() => void adminProfileQ.refetch()} />;
  }

  const p = adminProfileQ.data;
  const name = draftName ?? p?.name ?? '';
  const email = draftEmail ?? p?.email ?? '';
  const gmailConnected = Boolean(gmail.data?.connected);

  const handleSave = async () => {
    setSaveMessage(null);
    setSaveError(null);
    if (!name.trim() || !email.trim()) {
      setSaveError('Name and email are required.');
      return;
    }
    try {
      await updateProfile.mutateAsync({ name: name.trim(), email: email.trim() });
      setDraftName(null);
      setDraftEmail(null);
      setSaveMessage('Administrator profile updated.');
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : 'Failed to update admin profile.');
    }
  };

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScreenHeader title="Admin Account" subtitle="System security & account details" />

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              refreshing={adminProfileQ.isRefetching}
              onRefresh={() => void adminProfileQ.refetch()}
              tintColor={theme.tint}
            />
          }>
          <Card style={styles.identityCard}>
            <Avatar name={p?.name || user?.name} size={60} />
            <View style={{ flex: 1, gap: 2 }}>
              <ThemedText type="headline">{p?.name || user?.name || 'Administrator'}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {p?.email || user?.email}
              </ThemedText>
              <View style={[styles.roleBadge, { backgroundColor: theme.accentSoft }]}>
                <ThemedText type="caption" style={{ color: theme.accent }}>
                  ROLE: ADMIN
                </ThemedText>
              </View>
            </View>
          </Card>

          <Card style={styles.card}>
            <SectionHeader title="Edit Admin Identity" />
            {saveError ? (
              <ThemedText type="small" themeColor="danger">
                {saveError}
              </ThemedText>
            ) : null}
            {saveMessage ? (
              <ThemedText type="small" style={{ color: theme.success }}>
                {saveMessage}
              </ThemedText>
            ) : null}
            <FormTextInput label="Name" value={name} onChangeText={setDraftName} />
            <FormTextInput label="Email" value={email} onChangeText={setDraftEmail} autoCapitalize="none" />
            <Button label="Save Admin Profile" onPress={() => void handleSave()} loading={updateProfile.isPending} fullWidth />
          </Card>

          {p?.security ? (
            <Card style={styles.card}>
              <SectionHeader title="Security Summary" />
              <View style={styles.metaRow}>
                <ThemedText type="small" themeColor="textSecondary">Active sessions</ThemedText>
                <ThemedText type="smallBold">{p.security.activeSessions}</ThemedText>
              </View>
              <View style={styles.metaRow}>
                <ThemedText type="small" themeColor="textSecondary">Token generation</ThemedText>
                <ThemedText type="smallBold">v{p.security.tokenVersion}</ThemedText>
              </View>
              <View style={styles.metaRow}>
                <ThemedText type="small" themeColor="textSecondary">Password protection</ThemedText>
                <ThemedText type="smallBold">{p.security.passwordProtection}</ThemedText>
              </View>
              <View style={styles.metaRow}>
                <ThemedText type="small" themeColor="textSecondary">Member since</ThemedText>
                <ThemedText type="smallBold">{formatDate(p.createdAt)}</ThemedText>
              </View>
            </Card>
          ) : null}

          <Card style={styles.card}>
            <SectionHeader title="Integrations & Settings" />
            <Pressable style={[styles.linkRow, { borderColor: theme.border }]} onPress={() => router.push('/account/change-password')}>
              <ThemedText type="default">Change Password</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">›</ThemedText>
            </Pressable>
            <Pressable style={[styles.linkRow, { borderColor: theme.border }]} onPress={() => router.push('/account/gmail')}>
              <View>
                <ThemedText type="default">Gmail Global Import</ThemedText>
                <ThemedText type="caption" themeColor={gmailConnected ? 'tint' : 'textSecondary'}>
                  {gmailConnected ? 'Connected' : 'Not connected'}
                </ThemedText>
              </View>
              <ThemedText type="small" themeColor="textSecondary">›</ThemedText>
            </Pressable>
            <Pressable style={[styles.linkRow, { borderColor: theme.border }]} onPress={() => router.push('/account/settings')}>
              <ThemedText type="default">Security & App Settings</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">›</ThemedText>
            </Pressable>
            <Button label="Log out" variant="danger" onPress={() => void logout()} fullWidth />
          </Card>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

function UserProfileView() {
  const theme = useTheme();
  const { user, logout } = useAuth();
  const profileQ = useProfile();
  const resumesQ = useResumes();
  const gmailQ = useGmailStatus();

  if (profileQ.isLoading) {
    return <LoadingState label="Loading your profile…" />;
  }
  if (profileQ.isError) {
    return <ErrorState error={profileQ.error} onRetry={() => void profileQ.refetch()} />;
  }

  const p = profileQ.data;
  const resumeCount = resumesQ.data?.resumes.length ?? 0;
  const gmailConnected = Boolean(gmailQ.data?.connected);

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top']}>
        <ScreenHeader
          title="Candidate Profile"
          subtitle="Used for TF-IDF matching & resume tailoring"
          right={<Button label="Edit" size="sm" variant="secondary" onPress={() => router.push('/account/edit')} />}
        />

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              refreshing={profileQ.isRefetching}
              onRefresh={() => void profileQ.refetch()}
              tintColor={theme.tint}
            />
          }>
          <Card style={styles.identityCard}>
            <Avatar name={p?.full_name || user?.name} size={60} />
            <View style={{ flex: 1, gap: 2 }}>
              <ThemedText type="headline">{p?.full_name || user?.name || 'Candidate'}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {p?.email || user?.email}
              </ThemedText>
              {p?.experience_years ? (
                <ThemedText type="caption" themeColor="tint">
                  {p.experience_years} years experience
                </ThemedText>
              ) : null}
            </View>
          </Card>

          <Card style={styles.card}>
            <SectionHeader title="Skills" actionLabel="Edit" onActionPress={() => router.push('/account/edit')} />
            {p?.skills && p.skills.length > 0 ? (
              <View style={styles.skillsWrap}>
                {p.skills.map((skill) => (
                  <View key={skill} style={[styles.skillPill, { backgroundColor: theme.backgroundSelected }]}>
                    <ThemedText type="caption" themeColor="tint">
                      {skill}
                    </ThemedText>
                  </View>
                ))}
              </View>
            ) : (
              <ThemedText type="small" themeColor="textSecondary">
                No skills listed yet. Add skills to improve match scores.
              </ThemedText>
            )}
          </Card>

          <Card style={styles.card}>
            <SectionHeader title="Tools & Account" />
            <Pressable style={[styles.linkRow, { borderColor: theme.border }]} onPress={() => router.push('/resumes')}>
              <View>
                <ThemedText type="default">My Resumes</ThemedText>
                <ThemedText type="caption" themeColor="textSecondary">
                  {resumeCount} {resumeCount === 1 ? 'resume' : 'resumes'} uploaded
                </ThemedText>
              </View>
              <ThemedText type="small" themeColor="textSecondary">›</ThemedText>
            </Pressable>
            <Pressable style={[styles.linkRow, { borderColor: theme.border }]} onPress={() => router.push('/reminders')}>
              <ThemedText type="default">Follow-up Reminders</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">›</ThemedText>
            </Pressable>
            <Pressable style={[styles.linkRow, { borderColor: theme.border }]} onPress={() => router.push('/account/gmail')}>
              <View>
                <ThemedText type="default">Gmail Integration</ThemedText>
                <ThemedText type="caption" themeColor={gmailConnected ? 'tint' : 'textSecondary'}>
                  {gmailConnected ? 'Connected' : 'Not connected'}
                </ThemedText>
              </View>
              <ThemedText type="small" themeColor="textSecondary">›</ThemedText>
            </Pressable>
            <Pressable style={[styles.linkRow, { borderColor: theme.border }]} onPress={() => router.push('/account/change-password')}>
              <ThemedText type="default">Change Password</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">›</ThemedText>
            </Pressable>
            <Pressable style={[styles.linkRow, { borderColor: theme.border }]} onPress={() => router.push('/account/settings')}>
              <ThemedText type="default">Settings & Security</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">›</ThemedText>
            </Pressable>
            <Button label="Log out" variant="danger" onPress={() => void logout()} fullWidth />
          </Card>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safeArea: { flex: 1 },
  scrollContent: { paddingHorizontal: Layout.gutter, paddingBottom: Spacing.five, gap: Spacing.three },
  identityCard: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  roleBadge: { alignSelf: 'flex-start', borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 3, marginTop: 4 },
  card: { gap: Spacing.two },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 },
  skillsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one },
  skillPill: { borderRadius: Radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
