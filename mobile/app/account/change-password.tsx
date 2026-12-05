import { router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { FormTextInput } from '@/components/form-text-input';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useAuth } from '@/hooks/use-auth';
import { useTheme } from '@/hooks/use-theme';
import { ApiError } from '@/types/api';

export default function ChangePasswordScreen() {
  const theme = useTheme();
  const { changePassword } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const onSubmit = async () => {
    setError(null);
    setSuccess(null);
    if (!currentPassword || !newPassword) {
      setError('Enter your current password and a new password.');
      return;
    }
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const msg = await changePassword({ currentPassword, newPassword });
      setSuccess(msg || 'Password updated successfully.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ThemedView style={styles.intro}>
          <ThemedText type="headline">Security Credentials</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Updating your password invalidates older sessions while keeping this device signed in.
          </ThemedText>
        </ThemedView>

        {error ? (
          <View style={[styles.banner, { borderColor: theme.danger }]}>
            <ThemedText type="small" themeColor="danger">
              {error}
            </ThemedText>
          </View>
        ) : null}

        {success ? (
          <View style={[styles.banner, { borderColor: theme.success }]}>
            <ThemedText type="small" style={{ color: theme.success }}>
              {success}
            </ThemedText>
          </View>
        ) : null}

        <Card style={styles.card}>
          <FormTextInput
            label="Current password"
            placeholder="Enter current password"
            secureTextEntry
            value={currentPassword}
            onChangeText={setCurrentPassword}
          />
          <FormTextInput
            label="New password"
            placeholder="At least 6 characters"
            secureTextEntry
            value={newPassword}
            onChangeText={setNewPassword}
          />
          <FormTextInput
            label="Confirm new password"
            placeholder="Re-enter new password"
            secureTextEntry
            value={confirmPassword}
            onChangeText={setConfirmPassword}
          />
          <Button label="Update password" onPress={onSubmit} loading={submitting} fullWidth />
          <Button label="Back" variant="ghost" onPress={() => router.back()} fullWidth />
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: Layout.gutter,
    paddingVertical: Spacing.three,
    gap: Spacing.three,
  },
  intro: {
    gap: Spacing.one,
    backgroundColor: 'transparent',
  },
  card: {
    gap: Spacing.three,
  },
  banner: {
    borderWidth: 1,
    borderRadius: Radius.md,
    padding: Spacing.three,
  },
});
