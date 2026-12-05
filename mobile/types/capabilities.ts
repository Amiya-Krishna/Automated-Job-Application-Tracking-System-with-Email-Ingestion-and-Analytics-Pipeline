import type { AuthUser } from '@/types/auth';

type Role = AuthUser['role'];

export interface CapabilityFeatures {
  userDashboard: boolean;
  matchedJobs: boolean;
  bookmarks: boolean;
  applications: boolean;
  jobNotes: boolean;
  reminders: boolean;
  resumes: boolean;
  resumeTailoring: boolean;
  candidateProfile: boolean;
  personalAnalytics: boolean;
  gmailImport: boolean;
  companies: boolean;
  sources: boolean;
  notifications: boolean;
  adminOverview: boolean;
  adminUsers: boolean;
  adminJobs: boolean;
  adminDiscovery: boolean;
  adminProfile: boolean;
  adminDeleteCompanies: boolean;
  adminDeleteSources: boolean;
}

export interface Capabilities {
  role: Role;
  portal: Role;
  features: CapabilityFeatures;
  trackedStatuses: string[];
}

export const DEFAULT_TRACKED_STATUSES = [
  'Interested',
  'Applied',
  'Interview Scheduled',
  'Assessment',
  'Offer Received',
  'Rejected',
  'Withdrawn',
] as const;

export function buildFallbackCapabilities(role?: Role | string | null): Capabilities {
  const isAdmin = role === 'admin';
  return {
    role: isAdmin ? 'admin' : 'user',
    portal: isAdmin ? 'admin' : 'user',
    features: {
      userDashboard: !isAdmin,
      matchedJobs: !isAdmin,
      bookmarks: !isAdmin,
      applications: !isAdmin,
      jobNotes: !isAdmin,
      reminders: !isAdmin,
      resumes: !isAdmin,
      resumeTailoring: !isAdmin,
      candidateProfile: !isAdmin,
      personalAnalytics: !isAdmin,
      gmailImport: true,
      companies: true,
      sources: true,
      notifications: true,
      adminOverview: isAdmin,
      adminUsers: isAdmin,
      adminJobs: isAdmin,
      adminDiscovery: isAdmin,
      adminProfile: isAdmin,
      adminDeleteCompanies: isAdmin,
      adminDeleteSources: isAdmin,
    },
    trackedStatuses: [...DEFAULT_TRACKED_STATUSES],
  };
}
