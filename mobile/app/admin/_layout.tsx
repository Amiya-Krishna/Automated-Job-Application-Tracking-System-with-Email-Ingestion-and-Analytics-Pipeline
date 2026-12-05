import { Stack } from 'expo-router';

import { ThemedStack } from '@/components/themed-stack';

export default function AdminLayout() {
  return (
    <ThemedStack>
      <Stack.Screen name="add-job" options={{ title: 'Publish Global Job' }} />
    </ThemedStack>
  );
}
