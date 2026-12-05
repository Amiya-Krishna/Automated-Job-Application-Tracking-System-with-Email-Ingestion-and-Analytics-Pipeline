import { api } from '@/services/api';

export interface DashboardPipeline {
  interested: number;
  applied: number;
  interview: number;
  assessment: number;
  offer: number;
  rejected: number;
  withdrawn: number;
}

export interface DashboardVisibleJob {
  id: number;
  title: string;
  company: string;
  location: string | null;
  remoteType: string | null;
  experienceLevel: string | null;
  jobType: string | null;
  salaryText: string | null;
  skills: string[];
  sourceName: string;
  sourceUrl: string | null;
  visibility: 'GLOBAL' | 'PRIVATE' | string;
  createdByRole: 'ADMIN' | 'USER' | string;
  sourceType: string;
  isBookmarked: boolean;
  matchScore: number | null;
  postedAt: string | null;
  scrapedAt: string | null;
}

export interface DashboardTrackedItem {
  id: number;
  company: string;
  role: string;
  status: string | null;
  applicationDate: string;
  interviewDate: string | null;
  sourceName: string | null;
  updatedAt: string;
}

export interface DashboardReminderItem {
  id: number;
  title: string;
  type: string;
  dueAt: string;
  completed: boolean;
  notes: string | null;
  jobId: number | null;
  trackedJobId: number | null;
}

export interface DashboardActivityItem {
  id: number;
  type: string;
  title: string;
  detail: string | null;
  createdAt: string;
}

export interface UserDashboardSummary {
  totalVisibleJobs: number;
  totalMatchedJobs: number;
  adminGlobalJobsCount: number;
  bookmarkedCount: number;
  manualJobsCount: number;
  emailJobsCount: number;
  extensionJobsCount: number;
  pipeline: DashboardPipeline;
  recentVisibleJobs: DashboardVisibleJob[];
  recentTrackedApplications: DashboardTrackedItem[];
  upcomingReminders: DashboardReminderItem[];
  overdueReminders: DashboardReminderItem[];
  personalActivity: DashboardActivityItem[];
}

export async function getUserDashboardSummary(): Promise<UserDashboardSummary> {
  const { data } = await api.get<{ data: UserDashboardSummary }>('/dashboard/summary');
  return data.data;
}
