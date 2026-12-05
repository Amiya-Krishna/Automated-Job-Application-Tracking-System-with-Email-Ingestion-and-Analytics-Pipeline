import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import api from "../api";
import AppShell from "../components/AppShell";
import JobDetailModal from "../components/JobDetailModal";
import { ErrorState, LoadingSkeleton, SourceBadge, StatusBadge } from "../components/StateViews";
import { useAuth } from "../context/AuthContext";
import toast from "react-hot-toast";

const TRACKED_STATUSES = [
  "Interested",
  "Applied",
  "Interview Scheduled",
  "Assessment",
  "Offer Received",
  "Rejected",
  "Withdrawn",
];

const CHART_COLORS = [
  "#6366f1",
  "#0284c7",
  "#0ea5e9",
  "#8b5cf6",
  "#10b981",
  "#f43f5e",
  "#64748b",
];

const csvCell = (value) => {
  const s = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

function formatDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function Dashboard() {
  const { user } = useAuth();
  const [summary, setSummary] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [syncingGmail, setSyncingGmail] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [sumRes, jobsRes] = await Promise.all([
        api.get("/dashboard/summary"),
        api.get("/jobs"),
      ]);
      setSummary(sumRes.data?.data || null);
      setJobs(Array.isArray(jobsRes.data) ? jobsRes.data : jobsRes.data?.data || []);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load dashboard");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleStatusChange = async (jobId, status) => {
    try {
      await api.put(`/jobs/${jobId}`, { status });
      toast.success(`Updated status to ${status}`);
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to update status");
    }
  };

  const handleDelete = async (jobId) => {
    try {
      await api.delete(`/jobs/${jobId}`);
      toast.success("Application removed");
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to delete job");
    }
  };

  const handleSyncGmail = async () => {
    setSyncingGmail(true);
    try {
      const res = await api.post("/gmail/sync");
      toast.success(res.data?.message || "Gmail synced");
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Connect Gmail under Integrations first");
    } finally {
      setSyncingGmail(false);
    }
  };

  const exportCsv = () => {
    const header = ["Company", "Role", "Status", "Source", "Application Date", "Interview Date", "Notes"];
    const rows = jobs.map((j) => [
      csvCell(j.company),
      csvCell(j.role),
      csvCell(j.status || "Applied"),
      csvCell(j.sourceName || "manual"),
      csvCell(formatDate(j.applicationDate)),
      csvCell(j.interviewDate || ""),
      csvCell(j.notes || ""),
    ]);
    const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "my-job-applications.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleBookmarkFromFeed = async (job) => {
    try {
      if (job.isBookmarked) {
        await api.delete(`/bookmarks/${job.id}`);
      } else {
        await api.post(`/bookmarks/${job.id}`);
      }
      setSummary((prev) =>
        prev
          ? {
              ...prev,
              bookmarkedCount: Math.max(0, (prev.bookmarkedCount || 0) + (job.isBookmarked ? -1 : 1)),
              recentVisibleJobs: prev.recentVisibleJobs.map((j) =>
                j.id === job.id ? { ...j, isBookmarked: !job.isBookmarked } : j,
              ),
            }
          : prev,
      );
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to toggle bookmark");
    }
  };

  const completeReminder = async (id) => {
    try {
      await api.patch(`/reminders/${id}`, { completed: true });
      toast.success("Reminder completed");
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to complete reminder");
    }
  };

  const filteredJobs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((job) => {
      if (statusFilter && String(job.status || "").toLowerCase() !== statusFilter.toLowerCase()) {
        return false;
      }
      if (!q) return true;
      return `${job.company || ""} ${job.role || ""} ${job.notes || ""}`.toLowerCase().includes(q);
    });
  }, [jobs, search, statusFilter]);

  const pipelineChartData = useMemo(() => {
    const p = summary?.pipeline || {};
    return [
      { name: "Interested", value: p.interested || 0 },
      { name: "Applied", value: p.applied || 0 },
      { name: "Interview", value: p.interview || 0 },
      { name: "Assessment", value: p.assessment || 0 },
      { name: "Offer", value: p.offer || 0 },
      { name: "Rejected", value: p.rejected || 0 },
      { name: "Withdrawn", value: p.withdrawn || 0 },
    ].filter((d) => d.value > 0);
  }, [summary]);

  const sourceChartData = useMemo(() => {
    if (!summary) return [];
    return [
      { name: "Admin Global", count: summary.adminGlobalJobsCount || 0 },
      { name: "My Manual", count: summary.manualJobsCount || 0 },
      { name: "My Email", count: summary.emailJobsCount || 0 },
      { name: "My Extension", count: summary.extensionJobsCount || 0 },
    ];
  }, [summary]);

  return (
    <AppShell>
      <div className="mx-auto max-w-7xl space-y-6 p-4 md:p-6">
        {/* Hero Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-cyan-600 dark:text-cyan-400">
              Personal Workspace
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-slate-100 sm:text-3xl">
              Welcome back{user?.name ? `, ${user.name}` : ""}
            </h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Track global openings shared by admins alongside your private jobs, bookmarks, notes, and follow-up reminders.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSyncGmail}
              disabled={syncingGmail}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {syncingGmail ? "Syncing Gmail..." : "Sync Gmail"}
            </button>
            <button
              type="button"
              onClick={exportCsv}
              className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Export CSV
            </button>
            <Link
              to="/add-job"
              className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-cyan-500"
            >
              + Add Job
            </Link>
          </div>
        </div>

        {loading && <LoadingSkeleton rows={5} />}
        {!loading && error && <ErrorState message={error} onRetry={load} />}

        {!loading && !error && summary && (
          <>
            {/* Visibility & Ingestion KPI Cards */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <KpiCard label="Visible Jobs" value={summary.totalVisibleJobs ?? 0} hint={`${summary.adminGlobalJobsCount ?? 0} global`} accent="cyan" />
              <KpiCard label="Matched (70%+)" value={summary.totalMatchedJobs ?? 0} hint="Personalized score" accent="emerald" />
              <KpiCard label="Saved Jobs" value={summary.bookmarkedCount ?? 0} hint="Private bookmarks" accent="amber" to="/saved-jobs" />
              <KpiCard label="My Manual" value={summary.manualJobsCount ?? 0} hint="Private manual" accent="violet" />
              <KpiCard label="My Email" value={summary.emailJobsCount ?? 0} hint="Gmail ingested" accent="sky" />
              <KpiCard label="My Extension" value={summary.extensionJobsCount ?? 0} hint="Chrome captured" accent="indigo" />
            </div>

            {/* Charts + Upcoming Follow-ups */}
            <div className="grid gap-6 lg:grid-cols-12">
              <div className="min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-4">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Application Pipeline</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {summary.pipeline?.total || 0} tracked applications
                </p>
                {pipelineChartData.length === 0 ? (
                  <p className="py-12 text-center text-xs text-slate-400">
                    Start tracking a job to visualize your application pipeline.
                  </p>
                ) : (
                  <div className="mt-3 h-52 w-full min-w-0">
                    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                      <PieChart>
                        <Pie data={pipelineChartData} dataKey="value" nameKey="name" innerRadius={42} outerRadius={72} paddingAngle={3}>
                          {pipelineChartData.map((_, i) => (
                            <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              <div className="min-w-0 overflow-hidden rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-4">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Your Job Access Breakdown</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">Global admin jobs vs your private inputs</p>
                <div className="mt-3 h-52 w-full min-w-0">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <BarChart data={sourceChartData}>
                      <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                      <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Bar dataKey="count" fill="#0891b2" radius={[8, 8, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Follow-up Reminders</h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Upcoming &amp; overdue deadlines</p>
                  </div>
                  <Link to="/reminders" className="text-xs font-semibold text-cyan-600 hover:underline dark:text-cyan-400">
                    Manage →
                  </Link>
                </div>
                <div className="mt-3 space-y-2">
                  {(summary.overdueReminders || []).map((r) => (
                    <div key={`od-${r.id}`} className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2 text-xs dark:border-rose-900/60 dark:bg-rose-950/30">
                      <div className="min-w-0">
                        <p className="truncate font-bold text-rose-900 dark:text-rose-200">Overdue: {r.title}</p>
                        <p className="text-[11px] text-rose-700 dark:text-rose-300">Due {formatDate(r.dueAt)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => completeReminder(r.id)}
                        className="shrink-0 rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 shadow-xs hover:text-emerald-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        Done
                      </button>
                    </div>
                  ))}
                  {(summary.upcomingReminders || []).map((r) => (
                    <div key={`up-${r.id}`} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800/70">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-800 dark:text-slate-100">{r.title}</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">Due {formatDate(r.dueAt)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => completeReminder(r.id)}
                        className="shrink-0 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:border-emerald-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      >
                        Done
                      </button>
                    </div>
                  ))}
                  {!(summary.overdueReminders?.length || summary.upcomingReminders?.length) && (
                    <p className="py-8 text-center text-xs text-slate-400">
                      No upcoming reminders scheduled.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Recent Visible Jobs & Personal Activity */}
            <div className="grid gap-6 lg:grid-cols-12">
              <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Recent Visible Jobs</h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Latest Global openings and your Personal imports</p>
                  </div>
                  <Link to="/matched-jobs" className="text-xs font-semibold text-cyan-600 hover:underline dark:text-cyan-400">
                    Explore all →
                  </Link>
                </div>
                <div className="mt-4 space-y-2.5">
                  {(summary.recentVisibleJobs || []).length === 0 ? (
                    <p className="py-6 text-center text-xs text-slate-400">No visible jobs yet.</p>
                  ) : (
                    summary.recentVisibleJobs.map((j) => (
                      <div
                        key={j.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/40"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                j.visibility === "GLOBAL"
                                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                                  : "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300"
                              }`}
                            >
                              {j.visibility === "GLOBAL" ? "Global" : "Personal"}
                            </span>
                            <span className="text-sm font-bold text-slate-900 dark:text-slate-100">{j.title}</span>
                          </div>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            {j.company}{j.location ? ` · ${j.location}` : ""} · {j.sourceType}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => toggleBookmarkFromFeed(j)}
                            className={`rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                              j.isBookmarked
                                ? "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                                : "border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            }`}
                          >
                            {j.isBookmarked ? "★" : "☆"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedJobId(j.id)}
                            className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-700 dark:bg-cyan-600"
                          >
                            Inspect
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Personal Activity Feed</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">Recent status updates &amp; tracking milestones</p>
                <div className="mt-4 space-y-2.5">
                  {(summary.personalActivity || []).length === 0 ? (
                    <p className="py-6 text-center text-xs text-slate-400">No application activity recorded yet.</p>
                  ) : (
                    summary.personalActivity.map((act, idx) => (
                      <div key={`${act.id}-${idx}`} className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-800/40">
                        <p className="font-bold text-slate-800 dark:text-slate-100">{act.title}</p>
                        <p className="mt-0.5 text-cyan-700 dark:text-cyan-400">{act.detail}</p>
                        <p className="mt-0.5 text-[11px] text-slate-400">{formatDate(act.at)}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            {/* Tracked Applications Table */}
            <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Your Tracked Applications</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">Quick status management across manual, email, extension, and tracked global jobs</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter company or role..."
                    className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    aria-label="Filter tracked jobs by status"
                    className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <option value="">All Statuses</option>
                    {TRACKED_STATUSES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
              </div>

              {filteredJobs.length === 0 ? (
                <div className="py-10 text-center">
                  <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">No tracked applications match this view</p>
                  <Link to="/add-job" className="mt-2 inline-block text-xs font-bold text-cyan-600 hover:underline">
                    + Track your first job
                  </Link>
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:border-slate-800">
                        <th className="py-2.5 pr-4">Company &amp; Role</th>
                        <th className="py-2.5 pr-4">Source</th>
                        <th className="py-2.5 pr-4">Applied</th>
                        <th className="py-2.5 pr-4">Status</th>
                        <th className="py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredJobs.slice(0, 12).map((job) => (
                        <tr key={job.id}>
                          <td className="py-3 pr-4">
                            <p className="font-bold text-slate-900 dark:text-slate-100">{job.role}</p>
                            <p className="text-slate-500 dark:text-slate-400">{job.company}</p>
                          </td>
                          <td className="py-3 pr-4">
                            <SourceBadge source={job.sourceName || "manual"} />
                          </td>
                          <td className="py-3 pr-4 text-slate-500 dark:text-slate-400">
                            {formatDate(job.applicationDate)}
                          </td>
                          <td className="py-3 pr-4">
                            <div className="flex items-center gap-2">
                              <StatusBadge status={job.status || "Applied"} />
                              <select
                                value={job.status || "Applied"}
                                onChange={(e) => handleStatusChange(job.id, e.target.value)}
                                aria-label={`Status for ${job.role}`}
                                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                              >
                                {TRACKED_STATUSES.map((s) => (
                                  <option key={s} value={s}>{s}</option>
                                ))}
                                <option value="Interview">Interview (Legacy)</option>
                                <option value="Offer">Offer (Legacy)</option>
                              </select>
                            </div>
                          </td>
                          <td className="py-3 text-right">
                            <div className="inline-flex items-center gap-2">
                              <Link
                                to={`/edit-job/${job.id}`}
                                className="rounded-lg border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:border-cyan-400 dark:border-slate-700 dark:text-slate-200"
                              >
                                Edit
                              </Link>
                              <button
                                type="button"
                                onClick={() => handleDelete(job.id)}
                                className="rounded-lg border border-rose-200 px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300"
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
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

function KpiCard({ label, value, hint, accent = "cyan", to }) {
  const colors = {
    cyan: "border-cyan-200/80 dark:border-cyan-900/50",
    emerald: "border-emerald-200/80 dark:border-emerald-900/50",
    amber: "border-amber-200/80 dark:border-amber-900/50",
    violet: "border-violet-200/80 dark:border-violet-900/50",
    sky: "border-sky-200/80 dark:border-sky-900/50",
    indigo: "border-indigo-200/80 dark:border-indigo-900/50",
  };
  const body = (
    <div className={`rounded-2xl border bg-white p-4 shadow-sm transition hover:shadow-md dark:bg-slate-900 ${colors[accent] || colors.cyan}`}>
      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
      <p className="mt-1 text-2xl font-black text-slate-900 dark:text-slate-100">{value}</p>
      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{hint}</p>
    </div>
  );
  return to ? <Link to={to}>{body}</Link> : body;
}

export default Dashboard;
