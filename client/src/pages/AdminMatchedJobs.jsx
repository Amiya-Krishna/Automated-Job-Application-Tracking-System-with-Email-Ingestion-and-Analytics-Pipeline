import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import AdminDeleteButton from "../components/AdminDeleteButton";
import toast from "react-hot-toast";
import { safeWebUrl } from "../utils/links";

const SOURCE_LABELS = {
  MANUAL: "Manual",
  EMAIL: "Email",
  BROWSER_EXTENSION: "Browser Extension",
  DISCOVERY: "Discovery",
};

function formatDate(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

// Admin Panel Matched Jobs: system-wide catalog visibility WITHOUT candidate actions
// ("Tailor Resume" and "Queue Apply" are strictly removed here).
function AdminMatchedJobs() {
  const [jobs, setJobs] = useState([]);
  const [meta, setMeta] = useState({ page: 1, pageSize: 12, total: 0 });
  const [q, setQ] = useState("");
  const [visibility, setVisibility] = useState("");
  const [sourceType, setSourceType] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  const load = useCallback(async (page = 1) => {
    setIsLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: "12" });
      if (q.trim()) params.set("q", q.trim());
      if (visibility) params.set("visibility", visibility);
      if (sourceType) params.set("sourceType", sourceType);
      const res = await api.get(`/admin/jobs?${params.toString()}`);
      setJobs(res.data?.data || []);
      setMeta((prev) => ({ ...prev, ...(res.data?.meta || {}), page }));
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to load system jobs");
    } finally {
      setIsLoading(false);
    }
  }, [q, visibility, sourceType]);

  useEffect(() => {
    const t = setTimeout(() => load(1), 200);
    return () => clearTimeout(t);
  }, [load]);

  const totalPages = Math.max(1, Math.ceil((meta.total || 0) / (meta.pageSize || 12)));

  return (
    <AppShell>
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <span className="inline-flex rounded-full bg-rose-100 px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-rose-800 dark:bg-rose-950 dark:text-rose-300">
              Admin Catalog
            </span>
            <h1 className="mt-2.5 text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
              Matched &amp; System Jobs
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
              Review all global admin-published jobs and user-ingested records across the platform.
            </p>
          </div>
          <Link
            to="/admin/add-job"
            className="w-fit rounded-2xl bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-cyan-500"
          >
            + Add Global Job
          </Link>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3 rounded-[24px] border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search job title, company, or location..."
            className="min-h-[42px] min-w-[220px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <select
            value={visibility}
            onChange={(e) => setVisibility(e.target.value)}
            className="min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            <option value="">All visibility</option>
            <option value="GLOBAL">Global (Admin)</option>
            <option value="PRIVATE">Private (User)</option>
          </select>
          <select
            value={sourceType}
            onChange={(e) => setSourceType(e.target.value)}
            className="min-h-[42px] rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            <option value="">All sources</option>
            <option value="MANUAL">Manual</option>
            <option value="EMAIL">Email Ingestion</option>
            <option value="BROWSER_EXTENSION">Browser Extension</option>
            <option value="DISCOVERY">Discovery</option>
          </select>
          <button
            type="button"
            onClick={() => load(1)}
            className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            Refresh
          </button>
        </div>

        {isLoading ? (
          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[...Array(6)].map((_, i) => (
              <div key={i} className="h-44 animate-pulse rounded-[24px] bg-slate-200/70 dark:bg-slate-800" />
            ))}
          </div>
        ) : jobs.length === 0 ? (
          <div className="mt-8 rounded-[28px] border border-slate-200 bg-white px-6 py-16 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">No jobs match your filters</p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Publish a global job manually or run discovery to populate the catalog.
            </p>
          </div>
        ) : (
          <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {jobs.map((job) => {
              const isGlobal = (job.visibility || (job.owner_user_id ? "PRIVATE" : "GLOBAL")) === "GLOBAL";
              const srcLabel = SOURCE_LABELS[job.source_type] || job.job_sources?.name || "Discovery";
              return (
                <article
                  key={job.id}
                  className="flex flex-col justify-between rounded-[24px] border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="font-bold text-slate-900 dark:text-slate-100">{job.title || "Untitled role"}</h2>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          isGlobal
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                            : "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300"
                        }`}
                      >
                        {isGlobal ? "Global" : "Private"}
                      </span>
                    </div>

                    <p className="mt-1 text-sm font-medium text-slate-600 dark:text-slate-300">
                      {[job.companies?.name, job.location, job.remote_type].filter(Boolean).join(" · ")}
                    </p>

                    <div className="mt-3 flex flex-wrap gap-1.5">
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {srcLabel}
                      </span>
                      {job.platform && (
                        <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-xs font-semibold capitalize text-sky-800 dark:bg-sky-950 dark:text-sky-300">
                          {job.platform}
                        </span>
                      )}
                      {job.experience_level && (
                        <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                          {job.experience_level}
                        </span>
                      )}
                      {job.salary_text && (
                        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          {job.salary_text}
                        </span>
                      )}
                    </div>

                    {job.description && (
                      <p className="mt-3 line-clamp-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        {job.description}
                      </p>
                    )}

                    <p className="mt-3 text-[11px] text-slate-400 dark:text-slate-500">
                      Creator: {job.createdBy?.name || job.createdBy?.email || (isGlobal ? "Admin / System" : "User")}
                      {job.posted_at || job.scraped_at ? ` · ${formatDate(job.posted_at || job.scraped_at)}` : ""}
                    </p>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                    {safeWebUrl(job.source_url) ? (
                      <a
                        href={safeWebUrl(job.source_url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-semibold text-cyan-700 hover:underline dark:text-cyan-400"
                      >
                        View posting ↗
                      </a>
                    ) : (
                      <span className="text-xs text-slate-400">Internal entry</span>
                    )}

                    {isGlobal && (
                      <AdminDeleteButton
                        kind="jobs"
                        id={job.id}
                        label={job.title || "this job"}
                        onDeleted={(id) => {
                          setJobs((prev) => prev.filter((j) => j.id !== id));
                          setMeta((m) => ({ ...m, total: Math.max(0, (m.total || 1) - 1) }));
                        }}
                      />
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {!isLoading && jobs.length > 0 && (
          <div className="mt-8 flex items-center justify-center gap-4">
            <button
              onClick={() => load(meta.page - 1)}
              disabled={meta.page <= 1}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              ← Prev
            </button>
            <span className="text-sm font-semibold text-slate-500 dark:text-slate-400">
              Page {meta.page} of {totalPages} ({meta.total} jobs)
            </span>
            <button
              onClick={() => load(meta.page + 1)}
              disabled={meta.page >= totalPages}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              Next →
            </button>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default AdminMatchedJobs;
