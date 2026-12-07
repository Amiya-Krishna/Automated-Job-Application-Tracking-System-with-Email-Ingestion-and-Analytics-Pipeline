export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * Formats an application deadline deterministically in UTC as "DD Month YYYY"
 * (e.g. "20 December 2026"), independent of the device or runtime locale.
 * Returns null for missing, invalid, or calendar-overflow values so callers can omit safely.
 */
export function formatApplicationDeadline(value) {
  if (!value) return null;
  if (typeof value === "string") {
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
  } else if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
  } else if (!(value instanceof Date)) {
    return null;
  }

  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const year = d.getUTCFullYear();
  if (year < 1970 || year > 2100) return null;
  const monthName = MONTH_NAMES[d.getUTCMonth()];
  if (!monthName) return null;
  return `${d.getUTCDate()} ${monthName} ${year}`;
}

export function formatDate(value, fallback = "—", utc = false) {
  if (!value) return fallback;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return fallback;
  const opts = { month: "short", day: "numeric", year: "numeric" };
  if (utc) opts.timeZone = "UTC";
  return d.toLocaleDateString(undefined, opts);
}

export function formatDateTime(value, { includeYear = false, twoDigitHour = false, fallback = "" } = {}) {
  if (!value) return fallback;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return fallback;
  const options = {
    month: "short",
    day: "numeric",
    hour: twoDigitHour ? "2-digit" : "numeric",
    minute: "2-digit",
  };
  if (includeYear) options.year = "numeric";
  return d.toLocaleString(undefined, options);
}
