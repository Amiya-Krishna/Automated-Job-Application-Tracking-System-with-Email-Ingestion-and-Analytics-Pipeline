import { Link } from "react-router-dom";
import { safeWebUrl } from "../utils/links";

const SOURCE_LABELS = {
  MANUAL: "Manual",
  EMAIL: "Email",
  BROWSER_EXTENSION: "Extension",
  DISCOVERY: "Discovery",
  manual: "Manual",
  gmail: "Email",
  extension: "Extension",
  linkedin: "LinkedIn",
  indeed: "Indeed",
  naukri: "Naukri",
  internshala: "Internshala",
  wellfound: "Wellfound",
  unstop: "Unstop",
  remotive: "Remotive",
};

function scoreStyle(score) {
  if (score >= 70)
    return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300";
  if (score >= 40)
    return "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300";
  return "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300";
}

function formatDate(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function JobCard({
  job,
  onToggleBookmark,
  bookmarkBusy = false,
  onOpenDetails,
  onQuickTrack,
  trackBusy = false,
  onQueueApply,
  queuingBusy = false,
}) {
  const bestScore = job.match_scores?.[0]?.score ?? job.matchScore;
  const isGlobal =
    (job.visibility || (job.owner_user_id ? "PRIVATE" : "GLOBAL")) === "GLOBAL";
  const sourceLabel =
    SOURCE_LABELS[job.platform] ||
    SOURCE_LABELS[job.source_type] ||
    SOURCE_LABELS[job.sourceType] ||
    SOURCE_LABELS[job.job_sources?.name] ||
    "Direct";
  const trackedStatus = job.trackedJob?.status || null;
  const postingUrl = safeWebUrl(job.source_url);

  return (
    <article
      className={`flex flex-col justify-between rounded-3xl border bg-white p-5 shadow-sm transition hover:shadow-md dark:bg-slate-900 ${
        isGlobal
          ? "border-slate-200 dark:border-slate-800"
          : "border-violet-200/90 dark:border-violet-900/60"
      }`}
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-base font-bold leading-snug text-slate-900 dark:text-slate-100">
              {job.title || "Untitled role"}
            </h3>
            <p className="mt-0.5 truncate text-sm font-semibold text-slate-600 dark:text-slate-300">
              {job.companies?.name || job.company || "Unknown company"}
            </p>
          </div>

          <button
            type="button"
            onClick={() => onToggleBookmark?.(job)}
            disabled={bookmarkBusy}
            aria-label={job.isBookmarked ? "Remove bookmark" : "Save job"}
            title={
              job.isBookmarked
                ? "Remove from Saved Jobs"
                : "Save / Bookmark job"
            }
            className={`shrink-0 rounded-xl border px-2.5 py-1.5 text-xs font-bold transition disabled:opacity-50 ${
              job.isBookmarked
                ? "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                : "border-slate-200 bg-slate-50 text-slate-600 hover:border-amber-300 hover:text-amber-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            }`}
          >
            {job.isBookmarked ? "★ Saved" : "☆ Save"}
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          {job.location && <span>📍 {job.location}</span>}
          {job.remote_type && (
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-300">
              {job.remote_type}
            </span>
          )}
          {job.salary_text && (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
              {job.salary_text}
            </span>
          )}
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
              isGlobal
                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                : "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300"
            }`}
          >
            {isGlobal ? "Global Job" : "Personal Job"}
          </span>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            {sourceLabel}
          </span>
          {job.experience_level && (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
              {job.experience_level}
            </span>
          )}
          {job.job_type && (
            <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-semibold text-sky-800 dark:bg-sky-950 dark:text-sky-300">
              {job.job_type}
            </span>
          )}
          {bestScore != null && (
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${scoreStyle(Number(bestScore))}`}
            >
              Match {Math.round(Number(bestScore))}%
            </span>
          )}
          {trackedStatus && (
            <span className="rounded-full bg-cyan-100 px-2.5 py-0.5 text-[11px] font-bold text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300">
              {trackedStatus}
            </span>
          )}
        </div>

        {job.description ? (
          <p className="mt-3 line-clamp-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
            {job.description}
          </p>
        ) : (
          <p className="mt-3 text-xs italic text-slate-400 dark:text-slate-500">
            No description preview provided.
          </p>
        )}

        <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-400 dark:text-slate-500">
          <span>
            {job.posted_at || job.scraped_at
              ? `Posted ${formatDate(job.posted_at || job.scraped_at)}`
              : ""}
          </span>
          {(job.notesCount > 0 || job.remindersCount > 0) && (
            <span>
              {job.notesCount > 0
                ? `${job.notesCount} note${job.notesCount === 1 ? "" : "s"}`
                : ""}
              {job.notesCount > 0 && job.remindersCount > 0 ? " · " : ""}
              {job.remindersCount > 0
                ? `${job.remindersCount} reminder${job.remindersCount === 1 ? "" : "s"}`
                : ""}
            </span>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
        <button
          type="button"
          onClick={() => onOpenDetails?.(job)}
          className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 hover:text-cyan-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          Details &amp; Notes
        </button>

        <button
          type="button"
          onClick={() => onQuickTrack?.(job)}
          disabled={trackBusy}
          className="rounded-xl bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
        >
          {trackBusy ? "Saving..." : trackedStatus ? "Update Track" : "Track"}
        </button>

        <Link
          to={`/tailor?job=engine-${job.id}`}
          className="text-xs font-semibold text-cyan-700 hover:underline dark:text-cyan-400"
        >
          Tailor Resume
        </Link>

        {onQueueApply && (
          <button
            type="button"
            onClick={() => onQueueApply(job.id)}
            disabled={queuingBusy || job.status === "applied"}
            className="ml-auto rounded-xl bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-700 dark:hover:bg-slate-600"
          >
            {job.status === "applied"
              ? "Queued ✓"
              : queuingBusy
                ? "Queuing..."
                : "Queue apply"}
          </button>
        )}

        {postingUrl && !onQueueApply && (
          <a
            href={postingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto text-xs font-semibold text-cyan-700 hover:underline dark:text-cyan-400"
          >
            View posting ↗
          </a>
        )}
      </div>
    </article>
  );
}

export default JobCard;
