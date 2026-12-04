import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import { EmptyState, ErrorState, LoadingSkeleton } from "../components/StateViews";
import toast from "react-hot-toast";

const REMINDER_TYPES = [
  { value: "follow_up", label: "Follow-up after applying" },
  { value: "interview_prep", label: "Interview preparation" },
  { value: "assessment_deadline", label: "Assessment deadline" },
  { value: "application_deadline", label: "Application deadline" },
];

const BUCKET_STYLES = {
  overdue: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300",
  upcoming: "bg-cyan-100 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300",
  completed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
};

function typeLabel(type) {
  return REMINDER_TYPES.find((t) => t.value === type)?.label || "Follow-up";
}

function formatDue(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function Reminders() {
  const [reminders, setReminders] = useState([]);
  const [meta, setMeta] = useState({ upcoming: 0, overdue: 0, completed: 0 });
  const [trackedJobs, setTrackedJobs] = useState([]);
  const [filter, setFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);

  const [title, setTitle] = useState("");
  const [type, setType] = useState("follow_up");
  const [dueAt, setDueAt] = useState("");
  const [trackedJobId, setTrackedJobId] = useState("");
  const [notes, setNotes] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [remRes, jobsRes] = await Promise.all([
        api.get(`/reminders?filter=${filter}`),
        api.get("/jobs?limit=100").catch(() => ({ data: { data: [] } })),
      ]);
      setReminders(remRes.data?.data || []);
      setMeta(remRes.data?.meta || { upcoming: 0, overdue: 0, completed: 0 });
      setTrackedJobs(Array.isArray(jobsRes.data) ? jobsRes.data : jobsRes.data?.data || []);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load reminders");
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!title.trim() || !dueAt) {
      toast.error("Please provide a title and due date/time");
      return;
    }
    setCreating(true);
    try {
      await api.post("/reminders", {
        title: title.trim(),
        type,
        dueAt: new Date(dueAt).toISOString(),
        trackedJobId: trackedJobId ? Number(trackedJobId) : undefined,
        notes: notes.trim() || undefined,
      });
      toast.success("Reminder created");
      setTitle("");
      setDueAt("");
      setTrackedJobId("");
      setNotes("");
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to create reminder");
    } finally {
      setCreating(false);
    }
  };

  const toggleComplete = async (reminder) => {
    setBusyId(reminder.id);
    try {
      await api.patch(`/reminders/${reminder.id}`, {
        completed: !reminder.completedAt,
      });
      toast.success(reminder.completedAt ? "Reminder reopened" : "Reminder completed");
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to update reminder");
    } finally {
      setBusyId(null);
    }
  };

  const removeReminder = async (id) => {
    setBusyId(id);
    try {
      await api.delete(`/reminders/${id}`);
      toast.success("Reminder deleted");
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to delete reminder");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-cyan-600 dark:text-cyan-400">
              Follow-Up Planner
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-slate-100">
              Reminders &amp; Deadlines
            </h1>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
              Stay ahead of follow-ups, interview preparation milestones, and assessment deadlines.
            </p>
          </div>
          <Link
            to="/applied-jobs"
            className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            View Applied Jobs
          </Link>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-rose-200/80 bg-rose-50/70 p-4 dark:border-rose-900/50 dark:bg-rose-950/30">
            <p className="text-xs font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">Overdue</p>
            <p className="mt-1 text-3xl font-extrabold text-rose-900 dark:text-rose-100">{meta.overdue}</p>
          </div>
          <div className="rounded-2xl border border-cyan-200/80 bg-cyan-50/70 p-4 dark:border-cyan-900/50 dark:bg-cyan-950/30">
            <p className="text-xs font-semibold uppercase tracking-wider text-cyan-700 dark:text-cyan-300">Upcoming</p>
            <p className="mt-1 text-3xl font-extrabold text-cyan-900 dark:text-cyan-100">{meta.upcoming}</p>
          </div>
          <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/70 p-4 dark:border-emerald-900/50 dark:bg-emerald-950/30">
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">Completed</p>
            <p className="mt-1 text-3xl font-extrabold text-emerald-900 dark:text-emerald-100">{meta.completed}</p>
          </div>
        </div>

        {/* Create Reminder Form */}
        <form
          onSubmit={handleCreate}
          className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Schedule New Reminder</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Follow up with recruiter"
              required
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <select
              value={type}
              onChange={(e) => setType(e.target.value)}
              aria-label="Reminder type"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              {REMINDER_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
            <input
              type="datetime-local"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
              required
              aria-label="Due date and time"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <select
              value={trackedJobId}
              onChange={(e) => setTrackedJobId(e.target.value)}
              aria-label="Link to application"
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="">Optional: link application...</option>
              {trackedJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.role} — {j.company}
                </option>
              ))}
            </select>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional checklist or prep note..."
              className="min-w-[220px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={creating}
              className="rounded-xl bg-cyan-600 px-5 py-2 text-xs font-bold text-white transition hover:bg-cyan-500 disabled:opacity-50"
            >
              {creating ? "Saving..." : "+ Add Reminder"}
            </button>
          </div>
        </form>

        {/* Filter Tabs */}
        <div className="flex flex-wrap gap-2">
          {[
            { key: "all", label: `All (${meta.overdue + meta.upcoming + meta.completed})` },
            { key: "overdue", label: `Overdue (${meta.overdue})` },
            { key: "upcoming", label: `Upcoming (${meta.upcoming})` },
            { key: "completed", label: `Completed (${meta.completed})` },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilter(tab.key)}
              className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
                filter === tab.key
                  ? "bg-slate-950 text-white dark:bg-cyan-600"
                  : "border border-slate-200 bg-white text-slate-700 hover:border-cyan-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {loading && <LoadingSkeleton rows={4} />}
        {!loading && error && <ErrorState message={error} onRetry={load} />}
        {!loading && !error && reminders.length === 0 && (
          <EmptyState
            title="No reminders in this view"
            hint="Use the form above or open any job card to schedule a follow-up reminder."
          />
        )}

        {!loading && !error && reminders.length > 0 && (
          <div className="space-y-3">
            {reminders.map((r) => {
              const bucket = r.statusBucket || (r.completedAt ? "completed" : "upcoming");
              const linkedTitle = r.trackedJob
                ? `${r.trackedJob.role} · ${r.trackedJob.company}`
                : r.job
                ? `${r.job.title} · ${r.job.companies?.name || "Company"}`
                : null;
              return (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase ${
                          BUCKET_STYLES[bucket] || BUCKET_STYLES.upcoming
                        }`}
                      >
                        {bucket}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {typeLabel(r.type)}
                      </span>
                      <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        Due {formatDue(r.dueAt)}
                      </span>
                    </div>
                    <p
                      className={`text-sm font-bold ${
                        r.completedAt
                          ? "line-through text-slate-400 dark:text-slate-500"
                          : "text-slate-900 dark:text-slate-100"
                      }`}
                    >
                      {r.title}
                    </p>
                    {linkedTitle && (
                      <p className="text-xs font-medium text-cyan-700 dark:text-cyan-400">
                        {linkedTitle}
                      </p>
                    )}
                    {r.notes && (
                      <p className="text-xs text-slate-600 dark:text-slate-400">{r.notes}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => toggleComplete(r)}
                      className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:border-emerald-400 hover:text-emerald-700 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      {r.completedAt ? "Reopen" : "Mark Done"}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === r.id}
                      onClick={() => removeReminder(r.id)}
                      className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default Reminders;
