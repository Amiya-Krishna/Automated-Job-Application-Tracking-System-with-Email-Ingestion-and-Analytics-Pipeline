import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import UserManagement from "../components/UserManagement";
import AdminDeleteButton from "../components/AdminDeleteButton";
import { useAuth } from "../context/AuthContext";
import toast from "react-hot-toast";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Cell,
} from "recharts";

const card = "rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm";
const SOURCE_COLORS = ["#0891b2", "#ec4899", "#8b5cf6", "#10b981"];

function Stat({ label, value, hint, tone = "text-slate-900 dark:text-slate-100" }) {
  return (
    <div className={card}>
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</p>
      <p className={`mt-1.5 text-2xl font-black sm:text-3xl ${tone}`}>{value ?? "—"}</p>
      {hint && <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">{hint}</p>}
    </div>
  );
}

function fmtDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatUptime(seconds) {
  if (seconds == null) return "—";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m ${seconds % 60}s`;
}

// Centralized Admin Overview dashboard (no personal candidate/application metrics).
function Admin() {
  const { user } = useAuth();
  const [overview, setOverview] = useState(null);
  const [sources, setSources] = useState([]);
  const [companies, setCompanies] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const [o, s, c] = await Promise.all([
        api.get("/admin/overview"),
        api.get("/sources"),
        api.get("/companies?pageSize=100"),
      ]);
      setOverview(o.data?.data || null);
      setSources(s.data?.data || []);
      setCompanies(c.data?.data || []);
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to load admin data");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const refreshOverview = useCallback(async () => {
    try {
      const o = await api.get("/admin/overview");
      setOverview(o.data?.data || null);
    } catch { /* best-effort */ }
  }, []);

  const health = overview?.systemHealth || {};
  const sourceDist = overview?.jobSourceDistribution || [];
  const regTrends = overview?.userRegistrationTrends || [];
  const recentUsers = overview?.recentUsers || [];
  const recentJobs = overview?.recentJobs || [];
  const recentActivities = overview?.recentActivities || [];

  return (
    <AppShell>
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <span className="inline-flex rounded-full bg-rose-100 px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-rose-800 dark:bg-rose-950 dark:text-rose-300">
              System Administration
            </span>
            <h1 className="mt-2.5 text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
              Admin Overview
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
              Centralized management for accounts, global vs. private job ingestion, source distribution, and platform health.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              to="/admin/add-job"
              className="rounded-2xl bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-cyan-500"
            >
              + Add Global Job
            </Link>
            <Link
              to="/job-discovery"
              className="rounded-2xl bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700"
            >
              Run Discovery
            </Link>
            <button
              type="button"
              onClick={load}
              className="rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              Refresh
            </button>
          </div>
        </div>

        {isLoading ? (
          <div className="mt-6 space-y-4">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {[...Array(4)].map((_, i) => <div key={i} className="h-28 animate-pulse rounded-3xl bg-slate-200/70 dark:bg-slate-800" />)}
            </div>
            <div className="h-64 animate-pulse rounded-3xl bg-slate-200/70 dark:bg-slate-800" />
          </div>
        ) : (
          <>
            {/* System Health Strip */}
            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">PostgreSQL</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {health.database?.ok ? "Healthy" : "Check connection"}
                  </p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${health.database?.ok ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-rose-100 text-rose-800"}`}>
                  {health.database?.latencyMs != null ? `${health.database.latencyMs}ms` : "—"}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Queue / Redis</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100 capitalize">
                    {health.redis?.status || "standby"}
                  </p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${health.redis?.status === "connected" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"}`}>
                  {health.redis?.status === "connected" ? "Worker ready" : "Direct sync"}
                </span>
              </div>
              <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">Discovery Runs</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {overview?.discoveryRuns ?? 0} total
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  {health.discoveryQueue?.running || 0} active · {health.discoveryQueue?.failed24h || 0} failed
                </span>
              </div>
              <div className="flex items-center justify-between rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-400">API Uptime</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {formatUptime(health.uptimeSeconds)}
                  </p>
                </div>
                <span className="rounded-full bg-cyan-100 px-2.5 py-1 text-xs font-bold text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300">
                  Operational
                </span>
              </div>
            </div>

            {/* Accounts & Job Ownership KPIs */}
            <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="Registered Users" value={overview?.users} hint="Excludes admin accounts" tone="text-cyan-700 dark:text-cyan-400" />
              <Stat label="Registered Admins" value={overview?.admins} hint="Administrator accounts only" tone="text-rose-700 dark:text-rose-400" />
              <Stat label="Blocked" value={overview?.blockedUsers} hint="Restricted user accounts" tone="text-amber-600 dark:text-amber-400" />
              <Stat label="Total Jobs" value={overview?.totalJobs ?? overview?.jobs} hint={`${overview?.companies ?? 0} companies · ${overview?.sources ?? 0} boards`} />
            </div>

            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="Admin-Created (Global)" value={overview?.adminCreatedJobs} hint="Visible to all users" tone="text-emerald-600 dark:text-emerald-400" />
              <Stat label="User-Created (Private)" value={overview?.userCreatedJobs} hint="Scoped to individual owners" tone="text-violet-600 dark:text-violet-400" />
              <Stat label="Email Ingestion Jobs" value={overview?.emailJobs} hint="Imported via Gmail" />
              <Stat label="Browser Extension Jobs" value={overview?.extensionJobs} hint="Captured via Chrome extension" />
            </div>

            {/* Charts */}
            <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
              <section className={card}>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Job Source Distribution</h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  System-wide breakdown across Manual, Email Ingestion, Browser Extension, and Discovery.
                </p>
                <div className="mt-4 h-60 text-slate-500 dark:text-slate-400">
                  {sourceDist.every((d) => !d.count) ? (
                    <div className="flex h-full items-center justify-center text-sm text-slate-400">No jobs recorded yet</div>
                  ) : (
                    <ResponsiveContainer width="100%" height={230}>
                      <BarChart data={sourceDist} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} />
                        <XAxis dataKey="label" tick={{ fontSize: 11, fill: "currentColor" }} tickLine={false} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "currentColor" }} tickLine={false} />
                        <Tooltip />
                        <Bar dataKey="count" radius={[8, 8, 0, 0]}>
                          {sourceDist.map((entry, idx) => (
                            <Cell key={entry.source} fill={SOURCE_COLORS[idx % SOURCE_COLORS.length]} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </section>

              <section className={card}>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">User Registration Trends (14d)</h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Daily new candidate registrations (role = user).
                </p>
                <div className="mt-4 h-60 text-slate-500 dark:text-slate-400">
                  {regTrends.length === 0 ? (
                    <div className="flex h-full items-center justify-center text-sm text-slate-400">No registration trend data</div>
                  ) : (
                    <ResponsiveContainer width="100%" height={230}>
                      <AreaChart data={regTrends} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.15} />
                        <XAxis dataKey="label" tick={{ fontSize: 11, fill: "currentColor" }} tickLine={false} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "currentColor" }} tickLine={false} />
                        <Tooltip />
                        <Area type="monotone" dataKey="count" stroke="#0891b2" fill="#06b6d4" fillOpacity={0.2} strokeWidth={2} />
                      </AreaChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </section>
            </div>

            {/* Recent Users / Jobs / System Activity */}
            <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
              <section className={card}>
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Recent Registered Users</h2>
                  <Link to="/admin/users" className="text-xs font-semibold text-cyan-700 hover:underline dark:text-cyan-400">View all</Link>
                </div>
                <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
                  {recentUsers.length === 0 ? (
                    <li className="py-6 text-center text-xs text-slate-400">No registered users yet</li>
                  ) : recentUsers.map((u) => (
                    <li key={u.id} className="flex items-center justify-between gap-2 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{u.name || "—"}</p>
                        <p className="truncate text-xs text-slate-500 dark:text-slate-400">{u.email}</p>
                      </div>
                      <span className="shrink-0 text-xs text-slate-400">{fmtDateTime(u.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              </section>

              <section className={card}>
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Recently Added Jobs</h2>
                  <Link to="/admin/matched-jobs" className="text-xs font-semibold text-cyan-700 hover:underline dark:text-cyan-400">Browse all</Link>
                </div>
                <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
                  {recentJobs.length === 0 ? (
                    <li className="py-6 text-center text-xs text-slate-400">No jobs added yet</li>
                  ) : recentJobs.map((j) => (
                    <li key={j.id} className="flex items-start justify-between gap-2 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{j.title}</p>
                        <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                          {j.company} · {j.sourceType}
                        </p>
                      </div>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${j.visibility === "GLOBAL" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300"}`}>
                        {j.visibility}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              <section className={card}>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Recent System Activities</h2>
                <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
                  {recentActivities.length === 0 ? (
                    <li className="py-6 text-center text-xs text-slate-400">No recent activity logged</li>
                  ) : recentActivities.slice(0, 6).map((act) => (
                    <li key={act.id} className="py-2.5">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">{act.summary}</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">{act.actorRole} · {fmtDateTime(act.createdAt)}</p>
                    </li>
                  ))}
                </ul>
              </section>
            </div>

            <UserManagement currentUserId={user?.id} onChanged={refreshOverview} />

            <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
              <section className={card}>
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Global Discovery Sources</h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Job boards managed by administrators for global discovery.</p>
                <ul className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
                  {sources.map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="min-w-0 text-sm font-semibold capitalize text-slate-800 dark:text-slate-200">
                        <span className="block truncate">{s.name} <span className="font-normal text-slate-400">· {s.jobCount} jobs</span></span>
                        {s.baseUrl && <span className="block truncate text-xs font-normal normal-case text-slate-400">{s.baseUrl}</span>}
                      </span>
                      <AdminDeleteButton kind="sources" id={s.id} label={s.name} hasJobs={(s.jobCount || 0) > 0} onDeleted={() => load()} />
                    </li>
                  ))}
                </ul>
              </section>
              <section className={card}>
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Companies Directory</h2>
                <ul className="mt-3 max-h-96 divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
                  {companies.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                      <span className="truncate text-sm font-semibold text-slate-800 dark:text-slate-200">{c.name} <span className="font-normal text-slate-400">· {c.jobCount} jobs</span></span>
                      <AdminDeleteButton kind="companies" id={c.id} label={c.name} hasJobs={(c.jobCount || 0) > 0} onDeleted={() => load()} />
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}

export default Admin;
