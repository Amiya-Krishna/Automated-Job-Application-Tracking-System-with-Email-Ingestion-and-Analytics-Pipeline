import { useQuery } from '@tanstack/react-query';

import { useAuth } from '@/hooks/use-auth';
import { getUserDashboardSummary } from '@/services/dashboard';

export function useUserDashboardSummary() {
  const { status, isAdmin, can } = useAuth();

  return useQuery({
    queryKey: ['dashboard', 'summary'],
    queryFn: getUserDashboardSummary,
    enabled: status === 'authenticated' && !isAdmin && can('userDashboard'),
  });
}
