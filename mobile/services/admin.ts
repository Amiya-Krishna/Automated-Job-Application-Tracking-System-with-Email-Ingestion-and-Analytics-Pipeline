import { api } from '@/services/api';

export interface AdminOverview {
  users: number;
  totalUsers: number;
  admins: number;
  totalAdmins: number;
  activeUsers: number;
  blockedUsers: number;
  jobs: number;
  totalJobs: number;
  adminCreatedJobs: number;
  globalJobs: number;
  userCreatedJobs: number;
  privateJobs: number;
  emailJobs: number;
  extensionJobs: number;
  manualJobs: number;
  discoveryJobs: number;
  companies: number;
  sources: number;
  discoveryRuns: number;
  recentUsers: {
    id: number;
    name: string;
    email: string;
    role: string;
    status: string;
    createdAt: string;
  }[];
  recentJobs: AdminJobItem[];
  recentActivities: {
    id: number;
    type: string;
    title: string;
    detail: string | null;
    createdAt: string;
    actorRole?: string | null;
  }[];
  jobSourceDistribution: { name: string; count: number }[];
  userRegistrationTrends?: { date: string; count: number }[];
  systemHealth?: {
    database?: string;
    status?: string;
  };
}

export interface AdminProfile {
  id: number;
  name: string;
  email: string;
  role: 'admin';
  status: string;
  createdAt: string;
  security: {
    activeSessions: number;
    lastActiveAt: string | null;
    tokenVersion: number;
    passwordProtection: string;
  };
}

export interface AdminUserItem {
  id: number;
  name: string;
  email: string;
  role: 'user' | 'admin';
  status: 'ACTIVE' | 'BLOCKED' | string;
  createdAt: string;
  applicationsCount?: number;
  jobsCount?: number;
}

export interface AdminUsersResponse {
  data: AdminUserItem[];
  meta: {
    total: number;
    totalUsers: number;
    totalAdmins: number;
    activeUsers: number;
    blockedUsers: number;
    page: number;
    pageSize: number;
  };
}

export interface AdminJobItem {
  id: number;
  title: string;
  company: string;
  companyName?: string;
  location: string | null;
  remoteType?: string | null;
  remote_type?: string | null;
  experienceLevel?: string | null;
  experience_level?: string | null;
  jobType?: string | null;
  job_type?: string | null;
  salaryText?: string | null;
  salary_text?: string | null;
  skills?: string[];
  description?: string | null;
  sourceName?: string;
  sourceType?: string;
  source_url?: string | null;
  visibility: string;
  createdByRole: string;
  status?: string;
  scraped_at?: string | null;
  createdAt?: string | null;
}

export interface AdminJobsResponse {
  data: AdminJobItem[];
  meta: {
    total: number;
    page: number;
    pageSize: number;
  };
}

export interface CreateAdminJobInput {
  title: string;
  company: string;
  description?: string;
  location?: string;
  remoteType?: string;
  experienceLevel?: string;
  jobType?: string;
  salaryText?: string;
  skills?: string[];
  sourceUrl?: string;
  sourceName?: string;
}

export async function getAdminOverview(): Promise<AdminOverview> {
  const { data } = await api.get<{ data: AdminOverview }>('/admin/overview');
  return data.data;
}

export async function getAdminProfile(): Promise<AdminProfile> {
  const { data } = await api.get<{ data: AdminProfile }>('/admin/profile');
  return data.data;
}

export async function updateAdminProfile(input: { name?: string; email?: string }): Promise<AdminProfile> {
  const { data } = await api.patch<{ data: AdminProfile }>('/admin/profile', input);
  return data.data;
}

export async function listAdminUsers(params?: {
  q?: string;
  status?: string;
  role?: string;
  page?: number;
  pageSize?: number;
}): Promise<AdminUsersResponse> {
  const { data } = await api.get<AdminUsersResponse>('/admin/users', { params });
  return data;
}

export async function blockAdminUser(id: number): Promise<void> {
  await api.post(`/admin/users/${id}/block`);
}

export async function unblockAdminUser(id: number): Promise<void> {
  await api.post(`/admin/users/${id}/unblock`);
}

export async function updateAdminUserRole(id: number, role: 'user' | 'admin'): Promise<void> {
  await api.patch(`/admin/users/${id}/role`, { role });
}

export async function deleteAdminUser(id: number): Promise<void> {
  await api.delete(`/admin/users/${id}`);
}

export async function listAdminJobs(params?: {
  q?: string;
  visibility?: string;
  createdByRole?: string;
  sourceType?: string;
  status?: string;
  page?: number;
  pageSize?: number;
}): Promise<AdminJobsResponse> {
  const { data } = await api.get<AdminJobsResponse>('/admin/jobs', { params });
  return data;
}

export async function createAdminJob(input: CreateAdminJobInput): Promise<{ data: AdminJobItem; duplicate?: boolean }> {
  const { data } = await api.post<{ data: AdminJobItem; duplicate?: boolean }>('/admin/jobs', input);
  return data;
}

export async function deleteAdminJob(id: number): Promise<void> {
  await api.delete(`/jobs/history/${id}`);
}

export async function deleteAdminCompany(id: number): Promise<void> {
  await api.delete(`/admin/companies/${id}`);
}

export async function deleteAdminSource(id: number): Promise<void> {
  await api.delete(`/admin/sources/${id}`);
}
