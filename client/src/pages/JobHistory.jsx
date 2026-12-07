import { useCallback, useEffect, useMemo, useState } from "react";
import api from "../api";
import AppShell from "../components/AppShell";
import ConfirmDialog from "../components/ConfirmDialog";
import JobDetailModal from "../components/JobDetailModal";
import { EmptyState, ErrorState, LoadingSkeleton } from "../components/StateViews";
import { useAuth } from "../context/AuthContext";
import { safeWebUrl } from "../utils/links";
import toast from "react-hot-toast";

const MONTH_NAMES = [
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

const SOURCE_LABELS = {
  MANUAL: "Manual",
  EMAIL: "Email",
  BROWSER_EXTENSION: "Extension",
  DISCOVERY: "Discovery",
};

const EXPANDED_STORAGE_KEY = "tt_job_history_expanded_v1";

function loadSessionExpanded() {
  try {
    const raw = sessionStorage.getItem(EXPANDED_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // ignore storage errors
  }
  return null;
}

function saveSessionExpanded(state) {
  try {
    sessionStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

function formatCreationDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatDeadlineDate(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function buildJobSubline(job) {
  const parts = [];
  const loc = typeof job.location === "string" ? job.location.trim() : "";
  const work = typeof (job.workArrangement || job.remoteType) === "string" ? (job.workArrangement || job.remoteType).trim() : "";
  const emp = typeof (job.employmentType || job.jobType) === "string" ? (job.employmentType || job.jobType).trim() : "";
  if (loc) parts.push(loc);
  if (work && (!loc || !loc.toLowerCase().includes(work.toLowerCase()))) parts.push(work);
  if (emp && (!parts.some((p) => p.toLowerCase().includes(emp.toLowerCase())))) parts.push(emp);
  return parts.join(" · ");
}

function formatRetentionLabel(deletedAt, permanentDeleteAt) {
  const deadline = permanentDeleteAt
    ? new Date(permanentDeleteAt)
    : deletedAt
      ? new Date(new Date(deletedAt).getTime() + 30 * 24 * 60 * 60 * 1000)
      : null;
  if (!deadline || Number.isNaN(deadline.getTime())) return null;
  const remainingDays = Math.max(0, Math.ceil((deadline.getTime() - Date.now()) / 86400000));
  if (remainingDays === 0) return "Eligible for automatic deletion";
  if (remainingDays === 1) return "Auto-deletes in 1 day";
  return `Auto-deletes in ${remainingDays} days`;
}

function JobHistory() {
  const { isAdmin } = useAuth();

  // Active tab: "active" | "deleted" (admin) | "audit" (admin)
  const [tab, setTab] = useState("active");

  // Search & filter state
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [yearFilter, setYearFilter] = useState("");
  const [monthFilter, setMonthFilter] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);
  const [selectedJobId, setSelectedJobId] = useState(null);

  // Main API payload
  const [jobs, setJobs] = useState([]);
  const [facets, setFacets] = useState({ years: [], owners: [] });
  const [stats, setStats] = useState(null);
  const [meta, setMeta] = useState({ page: 1, pageSize: 25, total: 0, totalPages: 1 });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");

  // Collapsible Year / Month state + incremental month cache
  const [expandedYears, setExpandedYears] = useState(() => loadSessionExpanded()?.years || {});
  const [expandedMonths, setExpandedMonths] = useState(() => loadSessionExpanded()?.months || {});
  const [monthJobsCache, setMonthJobsCache] = useState({});
  const [loadingMonths, setLoadingMonths] = useState({});

  // Deletion & bulk deletion state
  const [selectedIds, setSelectedIds] = useState([]);
  const [deleteDialog, setDeleteDialog] = useState(null); // { mode: "single"|"bulk", job?, ids? }
  const [deleteReason, setDeleteReason] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [restoringId, setRestoringId] = useState(null);
  const [permanentDeleteTarget, setPermanentDeleteTarget] = useState(null);
  const [permanentlyDeletingId, setPermanentlyDeletingId] = useState(null);
  const [permanentDeleteError, setPermanentDeleteError] = useState("");

  // Admin audit log state
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditMeta, setAuditMeta] = useState({ page: 1, pageSize: 25, total: 0, totalPages: 1 });
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    saveSessionExpanded({ years: expandedYears, months: expandedMonths });
  }, [expandedYears, expandedMonths]);

  const buildQueryParams = useCallback(
    (overrides = {}) => {
      const params = new URLSearchParams();
      const qVal = overrides.search !== undefined ? overrides.search : search;
      const yVal = overrides.year !== undefined ? overrides.year : yearFilter;
      const mVal = overrides.month !== undefined ? overrides.month : monthFilter;
      const vVal = overrides.visibility !== undefined ? overrides.visibility : visibilityFilter;
      const sVal = overrides.sourceType !== undefined ? overrides.sourceType : sourceFilter;
      const oVal = overrides.ownerId !== undefined ? overrides.ownerId : ownerFilter;
      const sortVal = overrides.sort !== undefined ? overrides.sort : sort;
      const pVal = overrides.page !== undefined ? overrides.page : page;
      const psVal = overrides.pageSize !== undefined ? overrides.pageSize : 25;
      const onlyDel =
        overrides.onlyDeleted !== undefined ? overrides.onlyDeleted : tab === "deleted";

      if (qVal) params.set("search", qVal);
      if (yVal) params.set("year", String(yVal));
      if (mVal) params.set("month", String(mVal));
      if (vVal) params.set("visibility", vVal);
      if (sVal) params.set("sourceType", sVal);
      if (isAdmin && oVal) params.set("ownerId", String(oVal));
      if (sortVal) params.set("sort", sortVal);
      if (onlyDel) params.set("onlyDeleted", "true");
      params.set("page", String(pVal));
      params.set("pageSize", String(psVal));
      return params;
    },
    [search, yearFilter, monthFilter, visibilityFilter, sourceFilter, ownerFilter, sort, page, tab, isAdmin],
  );

  const loadHistory = useCallback(async () => {
    if (tab === "audit") return;
    setIsLoading(true);
    setError("");
    try {
      const params = buildQueryParams();
      const res = await api.get(`/jobs/history?${params.toString()}`);
      const payload = res.data || {};
      const nextJobs = payload.data || [];
      const nextFacets = payload.facets || { years: [], owners: [] };

      setJobs(nextJobs);
      setFacets(nextFacets);
      setStats(payload.stats || null);
      setMeta(payload.meta || { page: 1, pageSize: 25, total: nextJobs.length, totalPages: 1 });
      setMonthJobsCache({});
      setSelectedIds([]);

      // Auto-expand newest (or first) year and month when none of the visible groups are expanded yet
      if (nextFacets.years?.length > 0) {
        const firstYear = nextFacets.years[0];
        const firstMonth = firstYear.months?.[0];
        setExpandedYears((prev) => {
          const anyVisibleYearOpen = nextFacets.years.some((y) => prev[y.year]);
          return anyVisibleYearOpen ? prev : { ...prev, [firstYear.year]: true };
        });
        if (firstMonth) {
          const mk = `${firstYear.year}-${firstMonth.month}`;
          setExpandedMonths((prev) => {
            const anyVisibleMonthOpen = nextFacets.years.some((y) =>
              (y.months || []).some((m) => prev[`${y.year}-${m.month}`]),
            );
            return anyVisibleMonthOpen ? prev : { ...prev, [mk]: true };
          });
        }
      }
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load job history");
    } finally {
      setIsLoading(false);
    }
  }, [tab, buildQueryParams]);

  const loadAuditLogs = useCallback(async (auditPage = 1) => {
    if (!isAdmin) return;
    setAuditLoading(true);
    setAuditError("");
    try {
      const res = await api.get(`/admin/audit-logs/deletions?page=${auditPage}&pageSize=25`);
      setAuditLogs(res.data?.data || []);
      setAuditMeta(res.data?.meta || { page: auditPage, pageSize: 25, total: 0, totalPages: 1 });
    } catch (err) {
      setAuditError(err.response?.data?.message || "Failed to load deletion audit logs");
    } finally {
      setAuditLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (tab === "audit") {
      loadAuditLogs(1);
    } else {
      loadHistory();
    }
  }, [tab, loadHistory, loadAuditLogs]);

  // Map loaded page jobs into (year -> month -> jobs[])
  const loadedByMonth = useMemo(() => {
    const map = new Map();
    for (const j of jobs) {
      const d = new Date(j.createdAt);
      if (Number.isNaN(d.getTime())) continue;
      const key = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(j);
    }
    return map;
  }, [jobs]);

  // Year/Month hierarchy combining DB facet totals with loaded jobs & incremental month cache
  const yearGroups = useMemo(() => {
    const years = facets.years || [];
    return years
      .filter((y) => !yearFilter || Number(yearFilter) === y.year)
      .map((y) => ({
        ...y,
        months: (y.months || []).filter((m) => !monthFilter || Number(monthFilter) === m.month),
      }))
      .filter((y) => y.months.length > 0);
  }, [facets.years, yearFilter, monthFilter]);

  const fetchMonthJobs = async (y, m) => {
    const key = `${y}-${m}`;
    if (loadingMonths[key]) return;
    setLoadingMonths((prev) => ({ ...prev, [key]: true }));
    try {
      const params = buildQueryParams({ year: y, month: m, page: 1, pageSize: 50 });
      const res = await api.get(`/jobs/history?${params.toString()}`);
      setMonthJobsCache((prev) => ({ ...prev, [key]: res.data?.data || [] }));
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to load month jobs");
    } finally {
      setLoadingMonths((prev) => ({ ...prev, [key]: false }));
    }
  };

  const toggleYear = (y) => {
    setExpandedYears((prev) => ({ ...prev, [y]: !prev[y] }));
  };

  const toggleMonth = (y, m) => {
    const key = `${y}-${m}`;
    const willExpand = !expandedMonths[key];
    setExpandedMonths((prev) => ({ ...prev, [key]: willExpand }));
    if (willExpand && !monthJobsCache[key] && !loadedByMonth.has(key)) {
      fetchMonthJobs(y, m);
    }
  };

  const resetFilters = () => {
    setSearchInput("");
    setSearch("");
    setYearFilter("");
    setMonthFilter("");
    setVisibilityFilter("");
    setSourceFilter("");
    setOwnerFilter("");
    setSort("newest");
    setPage(1);
    setSelectedIds([]);
  };

  const toggleSelect = (jobId) => {
    setSelectedIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId],
    );
  };

  const deletableVisibleIds = useMemo(() => {
    const ids = new Set();
    for (const j of jobs) if (j.canDelete) ids.add(j.id);
    for (const list of Object.values(monthJobsCache)) {
      for (const j of list) if (j.canDelete) ids.add(j.id);
    }
    return [...ids];
  }, [jobs, monthJobsCache]);

  const removeDeletedFromState = (deletedIds) => {
    const removedSet = new Set(deletedIds.map(String));
    setJobs((prev) => prev.filter((j) => !removedSet.has(String(j.id))));
    setMonthJobsCache((prev) => {
      const next = {};
      for (const [k, list] of Object.entries(prev)) {
        next[k] = list.filter((j) => !removedSet.has(String(j.id)));
      }
      return next;
    });
    setSelectedIds((prev) => prev.filter((id) => !removedSet.has(String(id))));
  };

  const handleConfirmDelete = async () => {
    if (!deleteDialog || deleting) return;
    setDeleting(true);
    setDeleteError("");
    const reason = deleteReason.trim() || undefined;

    try {
      if (deleteDialog.mode === "single") {
        const target = deleteDialog.job;
        await api.delete(`/jobs/history/${target.id}`, {
          data: reason ? { reason } : undefined,
        });
        removeDeletedFromState([target.id]);
        toast.success(`Deleted "${target.title}"`);
      } else {
        const ids = deleteDialog.ids || [];
        const res = await api.post("/jobs/history/bulk-delete", { ids, reason });
        const deletedList = (res.data?.deleted || []).map((d) => d.id);
        const failedList = res.data?.failed || [];
        if (deletedList.length > 0) {
          removeDeletedFromState(deletedList);
        }
        if (failedList.length > 0 && deletedList.length > 0) {
          toast.success(`Deleted ${deletedList.length} job(s); ${failedList.length} could not be deleted`);
        } else if (failedList.length > 0) {
          const msg = failedList[0]?.message || "Could not delete selected jobs";
          setDeleteError(msg);
          toast.error(msg);
          setDeleting(false);
          return;
        } else {
          toast.success(`Deleted ${deletedList.length} job(s)`);
        }
      }
      setDeleteDialog(null);
      setDeleteReason("");
      loadHistory();
    } catch (err) {
      const msg = err.response?.data?.message || "Failed to delete job";
      setDeleteError(msg);
      toast.error(msg);
    } finally {
      setDeleting(false);
    }
  };

  const handleRestore = async (job) => {
    if (!job?.canRestore || restoringId || permanentlyDeletingId) return;
    setRestoringId(job.id);
    try {
      await api.post(`/jobs/history/${job.id}/restore`);
      removeDeletedFromState([job.id]);
      toast.success(`Restored "${job.title}"`);
      loadHistory();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to restore job");
    } finally {
      setRestoringId(null);
    }
  };

  const handleConfirmPermanentDelete = async () => {
    if (!permanentDeleteTarget || permanentlyDeletingId) return;
    const target = permanentDeleteTarget;
    setPermanentlyDeletingId(target.id);
    setPermanentDeleteError("");
    try {
      await api.delete(`/jobs/history/${target.id}/permanent`);
      removeDeletedFromState([target.id]);
      toast.success(`Permanently deleted "${target.title}"`);
      setPermanentDeleteTarget(null);
      loadHistory();
    } catch (err) {
      const msg = err.response?.data?.message || "Failed to permanently delete job";
      setPermanentDeleteError(msg);
      toast.error(msg);
    } finally {
      setPermanentlyDeletingId(null);
    }
  };

  const recentMonths = useMemo(() => {
    const chips = [];
    for (const y of facets.years || []) {
      for (const m of y.months || []) {
        chips.push({ year: y.year, month: m.month, label: `${m.monthName.slice(0, 3)} ${y.year}`, count: m.count });
        if (chips.length >= 6) return chips;
      }
    }
    return chips;
  }, [facets.years]);

  const hasActiveFilters = Boolean(
    search || yearFilter || monthFilter || visibilityFilter || sourceFilter || ownerFilter || sort !== "newest",
  );

  return (
    <AppShell>
      <div className="mx-auto w-full max-w-7xl space-y-6 px-3.5 py-6 sm:px-6 sm:py-8 lg:px-8">
        {/* Page Header */}
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <span
              className={`inline-flex rounded-full px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.24em] ${
                isAdmin
                  ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300"
                  : "bg-cyan-100 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300"
              }`}
            >
              {isAdmin ? "Catalog Archive" : "Timeline"}
            </span>
            <h1 className="mt-2.5 text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
              Job History
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
              {isAdmin
                ? "Chronological year-by-year and month-by-month archive of all platform jobs with moderation, recovery, and audit logging."
                : "Browse jobs chronologically by creation year and month, search across your visible openings, and manage or recover your deleted records."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
              {meta.total} {meta.total === 1 ? "job" : "jobs"}
            </span>
            <button
              type="button"
              onClick={() => (tab === "audit" ? loadAuditLogs(auditMeta.page) : loadHistory())}
              className="min-h-10 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              Refresh
            </button>
          </div>
        </div>

        {/* Job Statistics Strip */}
        {stats && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <StatMini label="Total Active" value={stats.totalActiveJobs} />
            <StatMini label="Global Jobs" value={stats.totalGlobalJobs} accent="text-cyan-600 dark:text-cyan-400" />
            <StatMini label={isAdmin ? "Private Jobs" : "My Personal"} value={stats.totalPrivateJobs} accent="text-violet-600 dark:text-violet-400" />
            <StatMini label="This Month" value={stats.jobsThisMonth} accent="text-emerald-600 dark:text-emerald-400" />
            <StatMini label="This Year" value={stats.jobsThisYear} />
            {stats.deletedJobsCount != null && (
              <button
                type="button"
                onClick={() => {
                  setTab(tab === "deleted" ? "active" : "deleted");
                  setPage(1);
                  setSelectedIds([]);
                }}
                className="min-w-0 rounded-2xl border border-rose-200/80 bg-white p-3.5 text-left shadow-sm transition hover:border-rose-400 dark:border-rose-900/50 dark:bg-slate-900"
              >
                <p className="truncate text-[11px] font-bold uppercase tracking-wider text-slate-400">Deleted Jobs</p>
                <p className="mt-1 text-xl font-black text-rose-600 dark:text-rose-400">{stats.deletedJobsCount}</p>
              </button>
            )}
          </div>
        )}

        {/* History / Deleted Jobs / Admin Audit Switcher */}
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Job history views">
          {[
            { id: "active", label: "Active History" },
            { id: "deleted", label: `Deleted / Recovery (${stats?.deletedJobsCount ?? 0})` },
            ...(isAdmin ? [{ id: "audit", label: "Deletion Audit Log" }] : []),
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => {
                setTab(item.id);
                setPage(1);
                setSelectedIds([]);
              }}
              className={`min-h-10 rounded-xl px-4 py-2 text-xs font-bold transition ${
                tab === item.id
                  ? "bg-slate-950 text-white dark:bg-cyan-600"
                  : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab === "audit" && isAdmin ? (
          <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Deletion Audit Log</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Tracks soft-deletions, bulk removals, and restores with actor role and timestamp.
              </p>
            </div>
            {auditLoading ? (
              <div className="p-5"><LoadingSkeleton rows={4} /></div>
            ) : auditError ? (
              <div className="p-5"><ErrorState message={auditError} onRetry={() => loadAuditLogs(auditMeta.page)} /></div>
            ) : auditLogs.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
                No deletion events recorded yet.
              </div>
            ) : (
              <>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {auditLogs.map((log) => (
                    <div key={log.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs">
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-bold text-slate-900 dark:text-slate-100">
                          {log.jobTitle || `Job #${log.jobId ?? log.trackedJobId}`}
                          {log.companyName ? ` · ${log.companyName}` : ""}
                        </p>
                        <p className="text-slate-500 dark:text-slate-400">
                          Action: <span className="font-semibold text-slate-700 dark:text-slate-200">{log.deletionType}</span>
                          {" · "}By: {log.actor?.name || log.actor?.email || `User #${log.deletedByUserId}`} ({log.deletedByRole})
                          {log.reason ? ` · Reason: ${log.reason}` : ""}
                        </p>
                      </div>
                      <span className="shrink-0 text-[11px] font-medium text-slate-400">
                        {formatDateTime(log.deletedAt)}
                      </span>
                    </div>
                  ))}
                </div>
                {auditMeta.totalPages > 1 && (
                  <div className="flex items-center justify-center gap-3 border-t border-slate-100 px-5 py-3 dark:border-slate-800">
                    <button
                      type="button"
                      disabled={auditMeta.page <= 1}
                      onClick={() => loadAuditLogs(auditMeta.page - 1)}
                      className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold disabled:opacity-40 dark:border-slate-700"
                    >
                      Previous
                    </button>
                    <span className="text-xs text-slate-500">
                      Page {auditMeta.page} of {auditMeta.totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={auditMeta.page >= auditMeta.totalPages}
                      onClick={() => loadAuditLogs(auditMeta.page + 1)}
                      className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold disabled:opacity-40 dark:border-slate-700"
                    >
                      Next
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        ) : (
          <>
            {/* Search & Filters */}
            <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-5">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                <input
                  type="search"
                  aria-label="Search jobs by company or title"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search by company name, job title, or location..."
                  className="min-h-10.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 md:col-span-5"
                />
                <select
                  aria-label="Filter by year"
                  value={yearFilter}
                  onChange={(e) => {
                    setYearFilter(e.target.value);
                    setPage(1);
                  }}
                  className="min-h-10.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 md:col-span-2"
                >
                  <option value="">All years</option>
                  {(facets.years || []).map((y) => (
                    <option key={y.year} value={String(y.year)}>
                      {y.year} ({y.count})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter by month"
                  value={monthFilter}
                  onChange={(e) => {
                    setMonthFilter(e.target.value);
                    setPage(1);
                  }}
                  className="min-h-10.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 md:col-span-2"
                >
                  <option value="">All months</option>
                  {MONTH_NAMES.map((name, idx) => (
                    <option key={name} value={String(idx + 1)}>
                      {name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Sort job history"
                  value={sort}
                  onChange={(e) => {
                    setSort(e.target.value);
                    setPage(1);
                  }}
                  className="min-h-10.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 md:col-span-3"
                >
                  <option value="newest">Sort: Newest to Oldest</option>
                  <option value="oldest">Sort: Oldest to Newest</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <select
                  aria-label="Filter by job visibility"
                  value={visibilityFilter}
                  onChange={(e) => {
                    setVisibilityFilter(e.target.value);
                    setPage(1);
                  }}
                  className="min-h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <option value="">All scopes</option>
                  <option value="GLOBAL">{isAdmin ? "Global catalog" : "Global jobs"}</option>
                  <option value="PRIVATE">{isAdmin ? "User private jobs" : "My personal jobs"}</option>
                </select>

                <select
                  aria-label="Filter by job source"
                  value={sourceFilter}
                  onChange={(e) => {
                    setSourceFilter(e.target.value);
                    setPage(1);
                  }}
                  className="min-h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <option value="">All sources</option>
                  <option value="MANUAL">Manual</option>
                  <option value="EMAIL">Email</option>
                  <option value="BROWSER_EXTENSION">Browser Extension</option>
                  <option value="DISCOVERY">Discovery</option>
                </select>

                {isAdmin && (facets.owners || []).length > 0 && (
                  <select
                    aria-label="Filter by job owner"
                    value={ownerFilter}
                    onChange={(e) => {
                      setOwnerFilter(e.target.value);
                      setPage(1);
                    }}
                    className="min-h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <option value="">All owners</option>
                    {facets.owners.map((o) => (
                      <option key={o.id} value={String(o.id)}>
                        {o.name || o.email} ({o.role})
                      </option>
                    ))}
                  </select>
                )}

                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="min-h-10 rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Reset filters
                  </button>
                )}
              </div>

              {/* Quick Navigation to Recent Months */}
              {recentMonths.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    Quick jump:
                  </span>
                  {recentMonths.map((chip) => {
                    const active =
                      Number(yearFilter) === chip.year && Number(monthFilter) === chip.month;
                    return (
                      <button
                        key={`${chip.year}-${chip.month}`}
                        type="button"
                        onClick={() => {
                          if (active) {
                            setYearFilter("");
                            setMonthFilter("");
                          } else {
                            setYearFilter(String(chip.year));
                            setMonthFilter(String(chip.month));
                            setExpandedYears((p) => ({ ...p, [chip.year]: true }));
                            setExpandedMonths((p) => ({ ...p, [`${chip.year}-${chip.month}`]: true }));
                          }
                          setPage(1);
                        }}
                        className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                          active
                            ? "bg-cyan-600 text-white"
                            : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                        }`}
                      >
                        {chip.label} ({chip.count})
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Bulk Selection Toolbar */}
            {tab === "active" && deletableVisibleIds.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <span>{selectedIds.length} selected</span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedIds(
                        selectedIds.length === deletableVisibleIds.length ? [] : deletableVisibleIds,
                      )
                    }
                    className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:border-cyan-400 dark:border-slate-700 dark:text-slate-200"
                  >
                    {selectedIds.length === deletableVisibleIds.length ? "Deselect all" : "Select deletable"}
                  </button>
                </div>

                {selectedIds.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedIds([])}
                      className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-300"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError("");
                        setDeleteReason("");
                        setDeleteDialog({ mode: "bulk", ids: selectedIds });
                      }}
                      className="rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-rose-500"
                    >
                      Delete Selected ({selectedIds.length})
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Main Chronological Tree */}
            {isLoading && <LoadingSkeleton rows={5} />}
            {!isLoading && error && <ErrorState message={error} onRetry={loadHistory} />}
            {!isLoading && !error && yearGroups.length === 0 && (
              <EmptyState
                title={tab === "deleted" ? "No deleted jobs in archive" : "No jobs found in history"}
                hint={
                  hasActiveFilters
                    ? "No job records matched your active search or date filters."
                    : tab === "deleted"
                      ? isAdmin
                        ? "Soft-deleted jobs will appear here for 30 days so admins can restore or permanently delete them."
                        : "Your soft-deleted jobs will appear here for 30 days so you can restore or permanently delete them."
                      : "Jobs created or imported into the system will appear organized by year and month here."
                }
                actionLabel={hasActiveFilters ? "Reset Filters" : undefined}
                onAction={hasActiveFilters ? resetFilters : undefined}
              />
            )}

            {!isLoading && !error && yearGroups.length > 0 && (
              <div className="space-y-4">
                {yearGroups.map((yGroup) => {
                  const yearOpen = Boolean(expandedYears[yGroup.year]);
                  return (
                    <section
                      key={yGroup.year}
                      className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900"
                    >
                      <button
                        type="button"
                        onClick={() => toggleYear(yGroup.year)}
                        aria-expanded={yearOpen}
                        className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/50"
                      >
                        <div className="flex items-center gap-3">
                          <span className="text-sm font-bold text-slate-400" aria-hidden="true">
                            {yearOpen ? "▾" : "▸"}
                          </span>
                          <span className="text-lg font-black text-slate-900 dark:text-slate-100">
                            {yGroup.year}
                          </span>
                        </div>
                        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                          {yGroup.count} {yGroup.count === 1 ? "job" : "jobs"}
                        </span>
                      </button>

                      {yearOpen && (
                        <div className="space-y-3 border-t border-slate-100 bg-slate-50/40 p-3 dark:border-slate-800 dark:bg-slate-950/40 sm:p-4">
                          {yGroup.months.map((mGroup) => {
                            const monthKey = `${yGroup.year}-${mGroup.month}`;
                            const monthOpen = Boolean(expandedMonths[monthKey]);
                            const monthJobs = monthJobsCache[monthKey] || loadedByMonth.get(monthKey) || [];
                            const monthBusy = Boolean(loadingMonths[monthKey]);

                            return (
                              <div
                                key={monthKey}
                                className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white dark:border-slate-800 dark:bg-slate-900"
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleMonth(yGroup.year, mGroup.month)}
                                  aria-expanded={monthOpen}
                                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/40"
                                >
                                  <div className="flex items-center gap-2.5">
                                    <span className="text-xs font-bold text-slate-400" aria-hidden="true">
                                      {monthOpen ? "▾" : "▸"}
                                    </span>
                                    <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                                      {mGroup.monthName}
                                    </span>
                                  </div>
                                  <span className="rounded-full bg-cyan-50 px-2.5 py-0.5 text-xs font-bold text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300">
                                    {mGroup.count} {mGroup.count === 1 ? "job" : "jobs"}
                                  </span>
                                </button>

                                {monthOpen && (
                                  <div className="border-t border-slate-100 p-3 dark:border-slate-800 sm:p-4">
                                    {monthBusy ? (
                                      <LoadingSkeleton rows={2} />
                                    ) : monthJobs.length === 0 ? (
                                      <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs text-slate-500 dark:text-slate-400">
                                        <span>
                                          {mGroup.count} job{mGroup.count === 1 ? "" : "s"} in {mGroup.monthName} {yGroup.year} (on another page).
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => fetchMonthJobs(yGroup.year, mGroup.month)}
                                          className="rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-1.5 font-semibold text-cyan-800 hover:bg-cyan-100 dark:border-cyan-900 dark:bg-cyan-950/50 dark:text-cyan-300"
                                        >
                                          Load {mGroup.monthName} jobs
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                        {monthJobs.map((job) => {
                                          const url = safeWebUrl(job.sourceUrl || job.applyUrl);
                                          const checked = selectedIds.includes(job.id);
                                          const srcLabel = SOURCE_LABELS[job.sourceType] || job.sourceName || "Discovery";
                                          const subline = buildJobSubline(job);
                                          const compText = job.compensation || job.salaryText || null;
                                          const topSkills = Array.isArray(job.skills) ? job.skills.filter(Boolean).slice(0, 3) : [];
                                          const deadlineText = formatDeadlineDate(job.applicationDeadline);
                                          return (
                                            <article
                                              key={job.id}
                                              className="flex min-w-0 flex-col justify-between rounded-2xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-800/30"
                                            >
                                              <div className="min-w-0 space-y-2">
                                                <div className="flex items-start justify-between gap-2">
                                                  <div className="flex min-w-0 items-start gap-2.5">
                                                    {tab === "active" && job.canDelete && (
                                                      <input
                                                        type="checkbox"
                                                        checked={checked}
                                                        onChange={() => toggleSelect(job.id)}
                                                        aria-label={`Select ${job.title} at ${job.company}`}
                                                        className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-cyan-600"
                                                      />
                                                    )}
                                                    <div className="min-w-0">
                                                      <button
                                                        type="button"
                                                        onClick={() => setSelectedJobId(job.id)}
                                                        className="wrap-break-word text-left text-sm font-bold text-slate-900 hover:text-cyan-700 dark:text-slate-100 dark:hover:text-cyan-300"
                                                      >
                                                        {job.title}
                                                      </button>
                                                      <p className="truncate text-xs font-semibold text-slate-600 dark:text-slate-300">
                                                        {job.company}
                                                      </p>
                                                      {subline && (
                                                        <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                                                          {subline}
                                                        </p>
                                                      )}
                                                    </div>
                                                  </div>
                                                </div>

                                                {(compText || isAdmin) && (
                                                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                                    {compText && (
                                                      <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                                        {compText}
                                                      </span>
                                                    )}
                                                    {isAdmin && job.visibility && (
                                                      <span className="rounded-full bg-slate-200/80 px-2 py-0.5 font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                                        {job.visibility}
                                                      </span>
                                                    )}
                                                    {isAdmin && (
                                                      <span className="rounded-full bg-white px-2 py-0.5 font-semibold text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700">
                                                        {srcLabel}
                                                      </span>
                                                    )}
                                                    {isAdmin && job.platform && (
                                                      <span className="rounded-full bg-sky-100 px-2 py-0.5 font-semibold capitalize text-sky-800 dark:bg-sky-950 dark:text-sky-300">
                                                        {job.platform}
                                                      </span>
                                                    )}
                                                  </div>
                                                )}

                                                {topSkills.length > 0 && (
                                                  <p className="wrap-break-word text-xs text-slate-600 dark:text-slate-300">
                                                    <span className="font-semibold text-slate-500 dark:text-slate-400">Skills: </span>
                                                    {topSkills.join(" · ")}
                                                  </p>
                                                )}

                                                {deadlineText && (
                                                  <p className="text-xs font-medium text-amber-700 dark:text-amber-300">
                                                    Application deadline: {deadlineText}
                                                  </p>
                                                )}

                                                {isAdmin && (
                                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                                                    <span>Created {formatCreationDate(job.createdAt)}</span>
                                                    {job.ownerLabel && <span>Source/Owner: {job.ownerLabel}</span>}
                                                  </div>
                                                )}

                                                {tab === "deleted" && job.deletedAt && (
                                                  <p className="text-[11px] text-rose-600 dark:text-rose-400">
                                                    Deleted {formatCreationDate(job.deletedAt)}
                                                    {formatRetentionLabel(job.deletedAt, job.permanentDeleteAt)
                                                      ? ` · ${formatRetentionLabel(job.deletedAt, job.permanentDeleteAt)}`
                                                      : ""}
                                                    {job.deletionReason ? ` · ${job.deletionReason}` : ""}
                                                  </p>
                                                )}
                                              </div>

                                              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-2.5 dark:border-slate-700/80">
                                                <div className="flex flex-wrap items-center gap-3">
                                                  <button
                                                    type="button"
                                                    onClick={() => setSelectedJobId(job.id)}
                                                    className="text-xs font-semibold text-slate-700 hover:text-cyan-700 dark:text-slate-300 dark:hover:text-cyan-400"
                                                  >
                                                    View details
                                                  </button>
                                                  {url && (
                                                    <a
                                                      href={url}
                                                      target="_blank"
                                                      rel="noopener noreferrer"
                                                      className="text-xs font-semibold text-cyan-700 hover:underline dark:text-cyan-400"
                                                    >
                                                      View posting ↗
                                                    </a>
                                                  )}
                                                  {!url && isAdmin && (
                                                    <span className="text-[11px] text-slate-400">Internal record</span>
                                                  )}
                                                </div>

                                                <div className="flex flex-wrap items-center gap-2">
                                                  {tab === "active" && job.canDelete && (
                                                    <button
                                                      type="button"
                                                      onClick={() => {
                                                        setDeleteError("");
                                                        setDeleteReason("");
                                                        setDeleteDialog({ mode: "single", job });
                                                      }}
                                                      aria-label={`Delete ${job.title} at ${job.company}`}
                                                      className="min-h-8.5 rounded-xl border border-rose-200 bg-white px-3 py-1 text-xs font-semibold text-rose-600 transition hover:bg-rose-50 dark:border-rose-900 dark:bg-slate-900 dark:text-rose-400 dark:hover:bg-rose-950/40"
                                                    >
                                                      Delete
                                                    </button>
                                                  )}

                                                  {tab === "deleted" && (job.canRestore || job.canPermanentDelete) && (
                                                    <>
                                                      {job.canRestore && (
                                                        <button
                                                          type="button"
                                                          disabled={Boolean(restoringId) || Boolean(permanentlyDeletingId)}
                                                          onClick={() => handleRestore(job)}
                                                          className="min-h-8.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300"
                                                        >
                                                          {restoringId === job.id ? "Restoring…" : "Restore"}
                                                        </button>
                                                      )}
                                                      {(job.canPermanentDelete ?? job.canRestore) && (
                                                        <button
                                                          type="button"
                                                          disabled={Boolean(restoringId) || Boolean(permanentlyDeletingId)}
                                                          onClick={() => {
                                                            setPermanentDeleteError("");
                                                            setPermanentDeleteTarget(job);
                                                          }}
                                                          className="min-h-8.5 rounded-xl border border-rose-300 bg-rose-600 px-3 py-1 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-700 dark:hover:bg-rose-600"
                                                        >
                                                          {permanentlyDeletingId === job.id ? "Deleting…" : "Permanent Delete"}
                                                        </button>
                                                      )}
                                                    </>
                                                  )}
                                                </div>
                                              </div>
                                            </article>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}

            {/* Server-side Pagination */}
            {!isLoading && !error && meta.totalPages > 1 && (
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  disabled={meta.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="min-h-10 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  ← Previous
                </button>
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Page {meta.page} of {meta.totalPages} ({meta.total} total)
                </span>
                <button
                  type="button"
                  disabled={meta.page >= meta.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="min-h-10 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  Next →
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(deleteDialog)}
        title="Are you sure you want to delete this job?"
        confirmLabel={
          deleting
            ? "Deleting…"
            : deleteDialog?.mode === "bulk"
              ? `Delete ${deleteDialog.ids?.length || 0} jobs`
              : "Delete job"
        }
        busy={deleting}
        error={deleteError}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!deleting) {
            setDeleteDialog(null);
            setDeleteError("");
          }
        }}
      >
        {deleteDialog?.mode === "single" && deleteDialog.job && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-slate-700 dark:bg-slate-800/60">
            <p className="font-bold text-slate-900 dark:text-slate-100">{deleteDialog.job.title}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">{deleteDialog.job.company}</p>
          </div>
        )}
        {deleteDialog?.mode === "bulk" && (
          <p className="font-semibold text-slate-800 dark:text-slate-100">
            You have selected {deleteDialog.ids?.length || 0} job(s) for removal.
          </p>
        )}
        <p>
          The job will no longer appear in active job listings or analytics. Deleted jobs move to Deleted Jobs and are permanently deleted automatically after 30 days unless restored.
        </p>
        <div>
          <label
            htmlFor="history-delete-reason"
            className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300"
          >
            Reason (optional)
          </label>
          <input
            id="history-delete-reason"
            type="text"
            value={deleteReason}
            onChange={(e) => setDeleteReason(e.target.value)}
            placeholder="e.g. No longer relevant or duplicate"
            maxLength={255}
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
        </div>
      </ConfirmDialog>

      {/* Permanent Delete Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(permanentDeleteTarget)}
        title="Permanently delete this job?"
        confirmLabel={permanentlyDeletingId ? "Deleting…" : "Permanent Delete"}
        tone="danger"
        busy={Boolean(permanentlyDeletingId)}
        error={permanentDeleteError}
        onConfirm={handleConfirmPermanentDelete}
        onCancel={() => {
          if (!permanentlyDeletingId) {
            setPermanentDeleteTarget(null);
            setPermanentDeleteError("");
          }
        }}
      >
        {permanentDeleteTarget && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-slate-700 dark:bg-slate-800/60">
            <p className="font-bold text-slate-900 dark:text-slate-100">{permanentDeleteTarget.title}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">{permanentDeleteTarget.company}</p>
          </div>
        )}
        <p>
          Are you sure you want to permanently delete this job? This action cannot be undone.
        </p>
      </ConfirmDialog>

      <JobDetailModal
        jobId={selectedJobId}
        onClose={() => setSelectedJobId(null)}
        onUpdated={loadHistory}
      />
    </AppShell>
  );
}

function StatMini({ label, value, accent = "text-slate-900 dark:text-slate-100" }) {
  return (
    <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <p className="truncate text-[11px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
      <p className={`mt-1 text-xl font-black ${accent}`}>{value ?? 0}</p>
    </div>
  );
}

export default JobHistory;
