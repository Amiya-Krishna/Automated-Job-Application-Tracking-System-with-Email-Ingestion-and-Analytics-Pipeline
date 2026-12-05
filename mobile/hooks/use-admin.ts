import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAuth } from '@/hooks/use-auth';
import {
  blockAdminUser,
  createAdminJob,
  deleteAdminCompany,
  deleteAdminJob,
  deleteAdminSource,
  deleteAdminUser,
  getAdminOverview,
  getAdminProfile,
  listAdminJobs,
  listAdminUsers,
  unblockAdminUser,
  updateAdminProfile,
  updateAdminUserRole,
  type CreateAdminJobInput,
} from '@/services/admin';

export function useAdminOverview() {
  const { status, isAdmin, can } = useAuth();

  return useQuery({
    queryKey: ['admin', 'overview'],
    queryFn: getAdminOverview,
    enabled: status === 'authenticated' && isAdmin && can('adminOverview'),
  });
}

export function useAdminProfile() {
  const { status, isAdmin, can } = useAuth();

  return useQuery({
    queryKey: ['admin', 'profile'],
    queryFn: getAdminProfile,
    enabled: status === 'authenticated' && isAdmin && can('adminProfile'),
  });
}

export function useUpdateAdminProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { name?: string; email?: string }) => updateAdminProfile(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'profile'] });
    },
  });
}

export function useAdminUsers(params?: {
  q?: string;
  status?: string;
  role?: string;
  page?: number;
  pageSize?: number;
}) {
  const { status, isAdmin, can } = useAuth();

  return useQuery({
    queryKey: ['admin', 'users', params ?? {}],
    queryFn: () => listAdminUsers(params),
    enabled: status === 'authenticated' && isAdmin && can('adminUsers'),
  });
}

export function useAdminUserMutations() {
  const qc = useQueryClient();
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['admin', 'users'] });
    void qc.invalidateQueries({ queryKey: ['admin', 'overview'] });
  };

  return {
    block: useMutation({ mutationFn: blockAdminUser, onSuccess: invalidate }),
    unblock: useMutation({ mutationFn: unblockAdminUser, onSuccess: invalidate }),
    setRole: useMutation({
      mutationFn: ({ id, role }: { id: number; role: 'user' | 'admin' }) => updateAdminUserRole(id, role),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: deleteAdminUser, onSuccess: invalidate }),
  };
}

export function useAdminJobs(params?: {
  q?: string;
  visibility?: string;
  createdByRole?: string;
  sourceType?: string;
  status?: string;
  page?: number;
  pageSize?: number;
}) {
  const { status, isAdmin, can } = useAuth();

  return useQuery({
    queryKey: ['admin', 'jobs', params ?? {}],
    queryFn: () => listAdminJobs(params),
    enabled: status === 'authenticated' && isAdmin && can('adminJobs'),
  });
}

export function useAdminJobMutations() {
  const qc = useQueryClient();
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['admin', 'jobs'] });
    void qc.invalidateQueries({ queryKey: ['admin', 'overview'] });
    void qc.invalidateQueries({ queryKey: ['companies'] });
    void qc.invalidateQueries({ queryKey: ['sources'] });
  };

  return {
    create: useMutation({ mutationFn: (input: CreateAdminJobInput) => createAdminJob(input), onSuccess: invalidate }),
    remove: useMutation({ mutationFn: deleteAdminJob, onSuccess: invalidate }),
    removeCompany: useMutation({ mutationFn: deleteAdminCompany, onSuccess: invalidate }),
    removeSource: useMutation({ mutationFn: deleteAdminSource, onSuccess: invalidate }),
  };
}
