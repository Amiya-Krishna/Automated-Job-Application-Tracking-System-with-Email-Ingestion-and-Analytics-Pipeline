import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import JobCard from "../components/JobCard";
import JobDetailModal from "../components/JobDetailModal";
import { EmptyState, ErrorState, LoadingSkeleton } from "../components/StateViews";
import toast from "react-hot-toast";

function SavedJobs() {
  const [jobs, setJobs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [visibility, setVisibility] = useState("ALL");
  const [bookmarkBusyId, setBookmarkBusyId] = useState(null);
  const [trackBusyId, setTrackBusyId] = useState(null);
  const [queuingId, setQueuingId] = useState(null);
  const [selectedJobId, setSelectedJobId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.get("/bookmarks");
      setJobs(res.data?.data || []);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load saved jobs");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const removeBookmark = async (job) => {
    const id = job.id ?? job.jobId;
    setBookmarkBusyId(id);
    try {
      await api.delete(`/bookmarks/${id}`);
      setJobs((prev) => prev.filter((item) => String(item.id ?? item.jobId) !== String(id)));
      toast.success("Removed from Saved Jobs");
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to remove bookmark");
    } finally {
      setBookmarkBusyId(null);
    }
  };

  const quickTrack = async (job) => {
    const id = job.id ?? job.jobId;
    setTrackBusyId(id);
    try {
      const res = await api.post(`/jobs/track/${id}`, { status: job.trackedJob ? job.trackedJob.status : "Interested" });
      const tracked = res.data?.data;
      setJobs((prev) =>
        prev.map((item) =>
          String(item.id ?? item.jobId) === String(id)
            ? {
                ...item,
                trackedJob: tracked
                  ? {
                      id: tracked.id,
                      status: tracked.status,
                      applicationDate: tracked.applicationDate,
                      interviewDate: tracked.interviewDate,
                    }
                  : item.trackedJob,
              }
            : item,
        ),
      );
      toast.success(job.trackedJob ? "Application updated" : "Added to Applied Jobs");
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to track job");
    } finally {
      setTrackBusyId(null);
    }
  };

  const queueApply = async (jobId) => {
    setQueuingId(jobId);
    try {
      await api.post(`/applications/${jobId}`);
      toast.success("Application queued");
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to queue application");
    } finally {
      setQueuingId(null);
    }
  };

  const filteredJobs = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return jobs.filter((job) => {
      const vis = job.visibility || (job.owner_user_id ? "PRIVATE" : "GLOBAL");
      if (visibility !== "ALL" && vis !== visibility) return false;
      if (!needle) return true;
      const hay = [
        job.title,
        job.companies?.name,
        job.company,
        job.location,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(needle);
    });
  }, [jobs, search, visibility]);

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-600 dark:text-amber-400">
              Bookmarks
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-slate-100">
              Saved Jobs
            </h1>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
              Your private shortlist across Global Admin openings and your Personal jobs. Bookmarks remain strictly private to your account.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
              {jobs.length} saved
            </span>
            <Link
              to="/matched-jobs"
              className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500"
            >
              Browse Jobs
            </Link>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter saved jobs by title, company, or location..."
            className="min-w-[220px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
          <select
            value={visibility}
            onChange={(e) => setVisibility(e.target.value)}
            aria-label="Filter saved jobs by visibility"
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All scopes</option>
            <option value="GLOBAL">Global Jobs</option>
            <option value="PRIVATE">Personal Jobs</option>
          </select>
        </div>

        {loading && <LoadingSkeleton rows={4} />}
        {!loading && error && <ErrorState message={error} onRetry={load} />}
        {!loading && !error && filteredJobs.length === 0 && (
          <EmptyState
            title={jobs.length === 0 ? "No saved jobs yet" : "No saved jobs match this filter"}
            hint={
              jobs.length === 0
                ? "Click Save on any Global or Personal job card to shortlist it here."
                : "Try clearing the search query or changing the scope filter."
            }
            actionLabel={jobs.length === 0 ? "Explore Matched Jobs" : "Clear Filters"}
            onAction={() => {
              if (jobs.length === 0) {
                window.location.assign("/matched-jobs");
              } else {
                setSearch("");
                setVisibility("ALL");
              }
            }}
          />
        )}

        {!loading && !error && filteredJobs.length > 0 && (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {filteredJobs.map((job) => {
              const normalized = { ...job, id: job.id ?? job.jobId, isBookmarked: true };
              return (
                <JobCard
                  key={normalized.id}
                  job={normalized}
                  onToggleBookmark={removeBookmark}
                  bookmarkBusy={String(bookmarkBusyId) === String(normalized.id)}
                  onOpenDetails={() => setSelectedJobId(normalized.id)}
                  onQuickTrack={quickTrack}
                  trackBusy={String(trackBusyId) === String(normalized.id)}
                  onQueueApply={queueApply}
                  queuingBusy={String(queuingId) === String(normalized.id)}
                />
              );
            })}
          </div>
        )}
      </div>

      {selectedJobId && (
        <JobDetailModal
          jobId={selectedJobId}
          onClose={() => setSelectedJobId(null)}
          onUpdated={load}
        />
      )}
    </AppShell>
  );
}

export default SavedJobs;
