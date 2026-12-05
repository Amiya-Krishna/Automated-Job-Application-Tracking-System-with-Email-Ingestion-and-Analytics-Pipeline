import { Redirect, router } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { FilterChips } from '@/components/filter-chips';
import { FormTextInput } from '@/components/form-text-input';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Layout, Radius, Spacing } from '@/constants/theme';
import { useAdminJobMutations } from '@/hooks/use-admin';
import { useAuth } from '@/hooks/use-auth';
import { useTheme } from '@/hooks/use-theme';
import { ApiError } from '@/types/api';

const REMOTE_OPTIONS = [
  { label: 'Remote', value: 'remote' },
  { label: 'Hybrid', value: 'hybrid' },
  { label: 'Onsite', value: 'onsite' },
] as const;

const LEVEL_OPTIONS = [
  { label: 'Intern', value: 'Intern' },
  { label: 'Junior', value: 'Junior' },
  { label: 'Mid', value: 'Mid' },
  { label: 'Senior', value: 'Senior' },
  { label: 'Lead', value: 'Lead' },
] as const;

const TYPE_OPTIONS = [
  { label: 'Full-time', value: 'Full-time' },
  { label: 'Internship', value: 'Internship' },
  { label: 'Contract', value: 'Contract' },
] as const;

export default function AdminAddJobScreen() {
  const { isAdmin, can } = useAuth();
  const theme = useTheme();
  const { create } = useAdminJobMutations();

  const [title, setTitle] = useState('');
  const [company, setCompany] = useState('');
  const [location, setLocation] = useState('');
  const [remoteType, setRemoteType] = useState<string>('remote');
  const [experienceLevel, setExperienceLevel] = useState<string>('Mid');
  const [jobType, setJobType] = useState<string>('Full-time');
  const [salaryText, setSalaryText] = useState('');
  const [skillsText, setSkillsText] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceName, setSourceName] = useState('manual');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (!isAdmin || !can('adminJobs')) {
    return <Redirect href="/" />;
  }

  const onSubmit = async () => {
    setError(null);
    if (!title.trim() || !company.trim()) {
      setError('Job title and company are required.');
      return;
    }
    try {
      const skills = skillsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await create.mutateAsync({
        title: title.trim(),
        company: company.trim(),
        location: location.trim() || undefined,
        remoteType: remoteType || undefined,
        experienceLevel: experienceLevel || undefined,
        jobType: jobType || undefined,
        salaryText: salaryText.trim() || undefined,
        skills: skills.length ? skills : undefined,
        sourceUrl: sourceUrl.trim() || undefined,
        sourceName: sourceName.trim() || 'manual',
        description: description.trim() || undefined,
      });
      router.replace('/admin-jobs');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to publish global job.');
    }
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: theme.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ThemedView style={styles.intro}>
          <ThemedText type="headline">Global Catalog Entry</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Jobs published here are marked GLOBAL and visible in every candidate&apos;s feed.
          </ThemedText>
        </ThemedView>

        {error ? (
          <View style={[styles.banner, { borderColor: theme.danger }]}>
            <ThemedText type="small" themeColor="danger">
              {error}
            </ThemedText>
          </View>
        ) : null}

        <Card style={styles.card}>
          <FormTextInput label="Job Title *" placeholder="Senior Backend Engineer" value={title} onChangeText={setTitle} />
          <FormTextInput label="Company *" placeholder="Acme Corp" value={company} onChangeText={setCompany} />
          <FormTextInput label="Location" placeholder="Bengaluru / Remote" value={location} onChangeText={setLocation} />

          <View style={styles.group}>
            <ThemedText type="smallBold">Remote mode</ThemedText>
            <FilterChips options={REMOTE_OPTIONS} value={remoteType} onChange={setRemoteType} label="Remote mode" />
          </View>

          <View style={styles.group}>
            <ThemedText type="smallBold">Experience level</ThemedText>
            <FilterChips options={LEVEL_OPTIONS} value={experienceLevel} onChange={setExperienceLevel} label="Experience level" />
          </View>

          <View style={styles.group}>
            <ThemedText type="smallBold">Job type</ThemedText>
            <FilterChips options={TYPE_OPTIONS} value={jobType} onChange={setJobType} label="Job type" />
          </View>

          <FormTextInput label="Salary / Compensation" placeholder="e.g. $140k - $175k" value={salaryText} onChangeText={setSalaryText} />
          <FormTextInput label="Skills (comma-separated)" placeholder="TypeScript, Node.js, PostgreSQL" value={skillsText} onChangeText={setSkillsText} />
          <FormTextInput label="Source Name" placeholder="manual" value={sourceName} onChangeText={setSourceName} />
          <FormTextInput label="Source URL" placeholder="https://..." value={sourceUrl} onChangeText={setSourceUrl} autoCapitalize="none" />
          <FormTextInput
            label="Job Description"
            placeholder="Role summary, responsibilities, requirements..."
            value={description}
            onChangeText={setDescription}
            multiline
            numberOfLines={5}
            style={{ minHeight: 110, textAlignVertical: 'top' }}
          />
          <Button label="Publish Global Job" onPress={onSubmit} loading={create.isPending} fullWidth />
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
  intro: { gap: Spacing.one, backgroundColor: 'transparent' },
  card: { gap: Spacing.three },
  group: { gap: Spacing.one },
  banner: { borderWidth: 1, borderRadius: Radius.md, padding: Spacing.three },
});
