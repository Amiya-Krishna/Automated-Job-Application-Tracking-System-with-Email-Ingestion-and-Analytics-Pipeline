/**
 * Several backend fields (match_scores.score, profile.experience_years,
 * the analytics percentage fields) are Prisma Decimal columns that
 * serialize to JSON strings, not numbers — see the comments in
 * types/jobs.ts, types/analytics.ts, and types/profile.ts for exactly
 * why. This is the one place that normalizes them, instead of every
 * screen re-deriving the same `typeof x === 'string' ? parseFloat(x) : x`
 * check.
 */
export function toNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Formats a 0-100 score/percentage-like value for display, or a dash if unavailable. */
export function formatPercent(value: string | number | null | undefined): string {
  const num = toNumber(value);
  return num === null ? '—' : `${Math.round(num)}%`;
}

/** Formats an ISO date string (date-only or full timestamp) as a short, locale-aware date. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(value: string | null | undefined, fallback = ''): string {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

const DEADLINE_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/**
 * Formats an application deadline deterministically in UTC as "DD Month YYYY"
 * (e.g. "20 December 2026"), independent of the device or runtime locale.
 * Returns null for missing, invalid, or calendar-overflow values so screens omit it safely.
 */
export function formatApplicationDeadline(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || /^\d+$/.test(trimmed)) return null;
    const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/);
    if (isoMatch) {
      const y = Number(isoMatch[1]);
      const m = Number(isoMatch[2]);
      const day = Number(isoMatch[3]);
      const utcCheck = new Date(Date.UTC(y, m - 1, day));
      if (
        utcCheck.getUTCFullYear() !== y ||
        utcCheck.getUTCMonth() + 1 !== m ||
        utcCheck.getUTCDate() !== day
      ) {
        return null;
      }
    }
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
  } else if (!(value instanceof Date)) {
    return null;
  }

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 1970 || year > 2100) return null;
  const monthName = DEADLINE_MONTH_NAMES[date.getUTCMonth()];
  if (!monthName) return null;
  return `${date.getUTCDate()} ${monthName} ${year}`;
}
