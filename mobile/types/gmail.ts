import type { StructuredJobDetails } from '@/types/jobs';

export interface GmailSyncStats {
  emailsScanned?: number;
  scanned?: number;
  pagesFetched?: number;
  relevantEmailsFound?: number;
  relevant?: number;
  newOpportunitiesCount?: number;
  applicationUpdatesCount?: number;
  duplicatesSkipped?: number;
  alreadyProcessedSkipped?: number;
  failedToParseCount?: number;
}

export interface GmailStatus {
  connected: boolean;
  lastSyncAt?: string | null;
  lastSyncStatus?: string | null;
  lastSyncStats?: GmailSyncStats | null;
}

export interface GmailAuthUrl {
  url: string;
}

export interface GmailScanMessage {
  id: string;
  messageId?: string;
  category?: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
  company?: string | null;
  role?: string | null;
  status?: string | null;
  contactEmail?: string | null;
  applyUrl?: string | null;
  originalUrl?: string | null;
}

export interface ParsedJobEmail {
  company: string;
  role: string;
  status: string;
  interviewDate: string;
  matched: boolean;
}

export interface GmailScanResult extends GmailScanMessage {
  parsed: ParsedJobEmail;
}

export interface GmailOpportunity {
  id: number;
  fingerprint: string;
  gmailMessageId: string;
  category: string;
  title: string;
  company: string;
  location: string | null;
  workArrangement: string | null;
  employmentType: string | null;
  compensation: string | null;
  skills: string[];
  applicationDeadline: string | null;
  originalUrl: string | null;
  applyUrl: string | null;
  applyUrlStatus: string;
  sourceName: string | null;
  senderEmail: string | null;
  emailSubject: string | null;
  receivedAt: string | null;
  confidence: number;
  status: 'new' | 'saved' | 'applied' | 'dismissed' | string;
  engineJobId: number | null;
  structuredDetails?: StructuredJobDetails | null;
}

export interface GmailSyncResponse {
  status: string;
  message: string;
  opportunities: GmailOpportunity[];
  applicationUpdates: GmailScanMessage[];
  messages: GmailScanMessage[];
  stats: GmailSyncStats;
}
