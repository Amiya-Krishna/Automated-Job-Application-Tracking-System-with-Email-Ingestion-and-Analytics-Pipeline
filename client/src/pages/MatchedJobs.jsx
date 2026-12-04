import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import JobCard from "../components/JobCard";
import JobDetailModal from "../components/JobDetailModal";
import { EmptyState, ErrorState, LoadingSkeleton } from "../components/StateViews";
import toast from "react-hot-toast";

const INITIAL_FILTERS = {
  q: "",
  location: "",
  remoteType: "",
  experienceLevel: "",
  jobType: "",
  source: "",
  visibility: "",
  status: "",
  minScore: "",
  bookmarked: false,
  sort: "score",
};

function MatchedJobs() {
  const [jobs, setJobs] = useState([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 12, total: 0, hasProfile: true });
  const [filters, setFilters] = useState(INITIAL_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState(INITIAL_FILTERS);
  const [savedPresets, setSavedPresets] = useState([]);
  const [presetName, setPresetName] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [bookmarkBusyId, setBookmarkBusyId] = useState(null);
  const [trackBusyId, setTrackBusyId] = useState(null);
  const [queuingId, setQueuingId] = useState(null);
  const [selectedJobId, setSelectedJobId] = useState(null);

  const loadPresets = useCallback(async () => {
    try {
      const res = await api.get("/filters");
      setSavedPresets(res.data?.data || []);
    } catch {
      // non-critical
    }
  }, []);

  const load = useCallback(async (page = 1, active = appliedFilters) => {
    setIsLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (active.q.trim()) params.set("q", active.q.trim());
      if (active.location.trim()) params.set("location", active.location.trim());
      if (active.remoteType) params.set("remoteType", active.remoteType);
      if (active.experienceLevel) params.set("experienceLevel", active.experienceLevel);
      if (active.jobType) params.set("jobType", active.jobType);
      if (active.source) params.set("source", active.source);
      if (active.visibility) params.set("visibility", active.visibility);
      if (active.status) params.set("status", active.status);
      if (active.minScore) params.set("minScore", active.minScore);
      if (active.bookmarked) params.set("bookmarked", "true");
      if (active.sort) params.set("sort", active.sort);
      params.set("page", String(page));
      params.set("pageSize", "12");

      const res = await api.get(`/engine/jobs?${params.toString()}`);
      setJobs(res.data?.data || []);
      setMeta((prev) => ({ ...prev, ...res.data?.meta, page }));
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load matched jobs");
    } finally {
      setIsLoading(false);
    }
  }, [appliedFilters]);

  useEffect(() => {
    loadPresets();
  }, [loadPresets]);

  useEffect(() => {
    load(1, appliedFilters);
  }, [load, appliedFilters]);

  const applyFilterSubmit = (e) => {
    e?.preventDefault();
    setAppliedFilters({ ...filters });
  };

  const resetFilters = () => {
    setFilters(INITIAL_FILTERS);
    setAppliedFilters(INITIAL_FILTERS);
  };

  const updateQuickSelect = (field, value) => {
    const next = { ...filters, [field]: value };
    setFilters(next);
    setAppliedFilters(next);
  };

  const saveCurrentPreset = async (e) => {
    e.preventDefault();
    if (!presetName.trim()) {
      toast.error("Enter a name for this saved filter");
      return;
    }
    setSavingPreset(true);
    try {
      await api.post("/filters", {
        name: presetName.trim(),
        filters: appliedFilters,
      });
      toast.success("Filter preset saved");
      setPresetName("");
      loadPresets();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to save filter preset");
    } finally {
      setSavingPreset(false);
    }
  };

  const applyPreset = (preset) => {
    const merged = { ...INITIAL_FILTERS, ...(preset.filters || {}) };
    setFilters(merged);
    setAppliedFilters(merged);
  };

  const deletePreset = async (id) => {
    try {
      await api.delete(`/filters/${id}`);
      setSavedPresets((prev) => prev.filter((p) => p.id !== id));
      toast.success("Saved filter removed");
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to remove filter");
    }
  };

  const toggleBookmark = async (job) => {
    setBookmarkBusyId(job.id);
    try {
      if (job.isBookmarked) {
        await api.delete(`/bookmarks/${job.id}`);
        toast.success("Removed from Saved Jobs");
      } else {
        await api.post(`/bookmarks/${job.id}`);
        toast.success("Saved to bookmarks");
      }
      setJobs((prev) =>
        prev.map((j) => (String(j.id) === String(job.id) ? { ...j, isBookmarked: !job.isBookmarked } : j)),
      );
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to toggle bookmark");
    } finally {
      setBookmarkBusyId(null);
    }
  };

  const quickTrack = async (job) => {
    setTrackBusyId(job.id);
    try {
      const nextStatus = job.trackedJob?.status || "Interested";
      const res = await api.post(`/jobs/track/${job.id}`, { status: nextStatus });
      const tracked = res.data?.data;
      setJobs((prev) =>
        prev.map((j) =>
          String(j.id) === String(job.id)
            ? {
                ...j,
                trackedJob: tracked
                  ? {
                      id: tracked.id,
                      status: tracked.status,
                      applicationDate: tracked.applicationDate,
                      interviewDate: tracked.interviewDate,
                    }
                  : j.trackedJob,
              }
            : j,
        ),
      );
      toast.success(job.trackedJob ? "Tracking synced" : "Added to Applied Jobs");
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
      setJobs((prev) =>
        prev.map((j) => (String(j.id) === String(jobId) ? { ...j, status: "applied" } : j)),
      );
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to queue application");
    } finally {
      setQueuingId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil((meta.total || 0) / (meta.pageSize || 12)));

  return (
    <AppShell>
      <div className="mx-auto max-w-7xl space-y-6 p-4 md:p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-cyan-600 dark:text-cyan-400">
              Job Feed &amp; Matching Engine
            </p>
            <h1 className="mt-1 text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
              Matched Jobs
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
              View Global jobs published by admins alongside your own Personal jobs imported manually, via Gmail, or through the extension.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/saved-jobs"
              className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-800 transition hover:bg-amber-100 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300"
            >
              ★ Saved Jobs
            </Link>
            <Link
              to="/add-job"
              className="rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-cyan-500"
            >
              + Add Personal Job
            </Link>
          </div>
        </div>

        {/* Profile Prompt */}
        {meta.hasProfile === false && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
            <span>Upload your resume or fill your candidate profile to unlock personalized TF-IDF match scores.</span>
            <Link to="/profile" className="font-bold underline">
              Complete Profile →
            </Link>
          </div>
        )}

        {/* Advanced Search & Filter Bar */}
        <form
          onSubmit={applyFilterSubmit}
          className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="grid gap-3 md:grid-cols-3">
            <input
              type="text"
              value={filters.q}
              onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
              placeholder="Search title, company, or keywords..."
              className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <input
              type="text"
              value={filters.location}
              onChange={(e) => setFilters((f) => ({ ...f, location: e.target.value }))}
              placeholder="Filter location (e.g. Bengaluru, Remote)..."
              className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="flex-1 rounded-xl bg-slate-950 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-slate-800 dark:bg-cyan-600 dark:hover:bg-cyan-500"
              >
                Search &amp; Filter
              </button>
              <button
                type="button"
                onClick={resetFilters}
                className="rounded-xl border border-slate-200 px-3.5 py-2.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Reset
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={filters.visibility}
              onChange={(e) => updateQuickSelect("visibility", e.target.value)}
              aria-label="Filter by visibility scope"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="">All Scopes (Global + Personal)</option>
              <option value="GLOBAL">Global Jobs Only</option>
              <option value="PRIVATE">My Personal Jobs Only</option>
            </select>

            <select
              value={filters.source}
              onChange={(e) => updateQuickSelect("source", e.target.value)}
              aria-label="Filter by job source"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="">All Sources</option>
              <option value="MANUAL">Manual Entry</option>
              <option value="EMAIL">Email Ingestion</option>
              <option value="BROWSER_EXTENSION">Browser Extension</option>
              <option value="DISCOVERY">Discovery Engine</option>
            </select>

            <select
              value={filters.remoteType}
              onChange={(e) => updateQuickSelect("remoteType", e.target.value)}
              aria-label="Filter by workplace arrangement"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="">Any Workplace</option>
              <option value="remote">Remote</option>
              <option value="hybrid">Hybrid</option>
              <option value="onsite">Onsite</option>
            </select>

            <select
              value={filters.experienceLevel}
              onChange={(e) => updateQuickSelect("experienceLevel", e.target.value)}
              aria-label="Filter by experience level"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="">All Experience Levels</option>
              <option value="Internship">Internship</option>
              <option value="Entry">Entry / Junior</option>
              <option value="Mid">Mid-level</option>
              <option value="Senior">Senior</option>
              <option value="Lead">Lead / Staff</option>
            </select>

            <select
              value={filters.jobType}
              onChange={(e) => updateQuickSelect("jobType", e.target.value)}
              aria-label="Filter by job type"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="">All Job Types</option>
              <option value="Full-time">Full-time</option>
              <option value="Part-time">Part-time</option>
              <option value="Contract">Contract</option>
              <option value="Internship">Internship</option>
            </select>

            <select
              value={filters.minScore}
              onChange={(e) => updateQuickSelect("minScore", e.target.value)}
              aria-label="Filter by minimum match score"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="">Any Match Score</option>
              <option value="40">40%+ Match</option>
              <option value="60">60%+ Match</option>
              <option value="70">70%+ High Match</option>
              <option value="85">85%+ Top Match</option>
            </select>

            <select
              value={filters.status}
              onChange={(e) => updateQuickSelect("status", e.target.value)}
              aria-label="Filter by engine status"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="">All Engine States</option>
              <option value="matched">Matched</option>
              <option value="new">New</option>
              <option value="applied">Queued / Applied</option>
            </select>

            <select
              value={filters.sort}
              onChange={(e) => updateQuickSelect("sort", e.target.value)}
              aria-label="Sort jobs"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="score">Sort: Best Match</option>
              <option value="newest">Sort: Newest</option>
              <option value="oldest">Sort: Oldest</option>
            </select>

            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={filters.bookmarked}
                onChange={(e) => updateQuickSelect("bookmarked", e.target.checked)}
                className="rounded text-amber-600"
              />
              Bookmarked only
            </label>
          </div>
        </form>

        {/* Saved Filter Presets */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Saved Filters:
            </span>
            {savedPresets.length === 0 ? (
              <span className="text-xs text-slate-500 dark:text-slate-400">None saved yet</span>
            ) : (
              savedPresets.map((preset) => (
                <span
                  key={preset.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-cyan-200 bg-cyan-50 px-3 py-1 text-xs font-semibold text-cyan-800 dark:border-cyan-900 dark:bg-cyan-950/60 dark:text-cyan-200"
                >
                  <button
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className="hover:underline"
                  >
                    {preset.name}
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete preset ${preset.name}`}
                    onClick={() => deletePreset(preset.id)}
                    className="ml-0.5 text-cyan-600 hover:text-rose-600 dark:text-cyan-400"
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>

          <form onSubmit={saveCurrentPreset} className="flex items-center gap-2">
            <input
              type="text"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              placeholder="Preset name..."
              className="w-40 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-800 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={savingPreset}
              className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {savingPreset ? "Saving..." : "Save Filter"}
            </button>
          </form>
        </div>

        {/* Results Count */}
        <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
          <span>
            Showing {jobs.length} of {meta.total} visible job{meta.total === 1 ? "" : "s"}
          </span>
          <span>
            Page {meta.page} of {totalPages}
          </span>
        </div>

        {isLoading && <LoadingSkeleton rows={6} />}
        {!isLoading && error && <ErrorState message={error} onRetry={() => load(meta.page)} />}
        {!isLoading && !error && jobs.length === 0 && (
          <EmptyState
            title="No visible jobs matched those filters"
            hint="Try loosening one of your search criteria, or add a personal job to start tracking."
            actionLabel="Clear Filters"
            onAction={resetFilters}
          />
        )}

        {!isLoading && !error && jobs.length > 0 && (
          <>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {jobs.map((job) => (
                <JobCard
                  key={job.id}
                  job={job}
                  onToggleBookmark={toggleBookmark}
                  bookmarkBusy={String(bookmarkBusyId) === String(job.id)}
                  onOpenDetails={() => setSelectedJobId(job.id)}
                  onQuickTrack={quickTrack}
                  trackBusy={String(trackBusyId) === String(job.id)}
                  onQueueApply={queueApply}
                  queuingBusy={String(queuingId) === String(job.id)}
                />
              ))}
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  disabled={meta.page <= 1}
                  onClick={() => load(meta.page - 1)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  Previous
                </button>
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Page {meta.page} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={meta.page >= totalPages}
                  onClick={() => load(meta.page + 1)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {selectedJobId && (
        <JobDetailModal
          jobId={selectedJobId}
          onClose={() => setSelectedJobId(null)}
          onUpdated={() => load(meta.page)}
        />
      )}
    </AppShell>
  );
}

export default MatchedJobs;
