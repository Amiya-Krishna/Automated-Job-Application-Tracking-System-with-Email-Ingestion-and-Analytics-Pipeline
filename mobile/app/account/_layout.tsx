import { Stack } from 'expo-router';

import { ThemedStack } from '@/components/themed-stack';

/**
 * A plain (non-tab) Stack for the profile-edit form, reached from the
 * Profile tab. Named `account`, not `profile`, deliberately — the
 * Profile *tab* already occupies the `/profile` route
 * (app/(drawer)/(tabs)/profile.tsx), and Expo Router can't have a file and a
 * folder both claim that exact segment, the same reason this app uses
 * `application`/`applications` and `job`/`jobs` as distinct pairs (see
 * app/application/_layout.tsx, app/job/_layout.tsx). Registered as a
 * sibling of `(drawer)` inside the root layout's authenticated
 * `Stack.Protected` block (app/_layout.tsx).
 */
export default function AccountLayout() {
  return (
    <ThemedStack>
      <Stack.Screen name="edit" options={{ title: 'Edit Profile' }} />
      <Stack.Screen name="settings" options={{ title: 'Settings' }} />
      <Stack.Screen name="change-password" options={{ title: 'Change Password' }} />
      <Stack.Screen name="gmail" options={{ title: 'Gmail Integration' }} />
    </ThemedStack>
  );
}
