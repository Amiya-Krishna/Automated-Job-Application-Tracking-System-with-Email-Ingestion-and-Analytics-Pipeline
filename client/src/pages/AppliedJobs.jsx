import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import { EmptyState, ErrorState, LoadingSkeleton, SourceBadge, StatusBadge } from "../components/StateViews";
import { safeWebUrl } from "../utils/links";
import toast from "react-hot-toast";

const APPLICATION_STATUSES = [
  "Interested",
  "Applied",
  "Interview Scheduled",
  "Assessment",
  "Offer Received",
  "Rejected",
  "Withdrawn",
];

const ALL_STATUS_OPTIONS = [
  ...APPLICATION_STATUSES,
  "Interview",
  "Offer",
];

const NOTE_CATEGORIES = [
  { value: "general", label: "General" },
  { value: "interest", label: "Why interested" },
  { value: "recruiter", label: "Recruiter contact" },
  { value: "prep", label: "Prep notes" },
  { value: "feedback", label: "Interview feedback" },
];

function formatDate(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function normalizeDateInput(value) {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(String(value))) return String(value).slice(0, 10);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

function AppliedJobs() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [activeRow, setActiveRow] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.get("/jobs/applied");
      setRows(res.data?.data || []);
    } catch (err) {
      setError(err.response?.data?.message || "Failed to load applied jobs");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const updateRowStatus = async (trackedJobId, status) => {
    try {
      await api.put(`/jobs/${trackedJobId}`, { status });
      toast.success(`Status updated to ${status}`);
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to update status");
    }
  };

  const deleteTrackedJob = async (trackedJobId) => {
    try {
      await api.delete(`/jobs/${trackedJobId}`);
      toast.success("Application removed");
      if (activeRow?.trackedJobId === trackedJobId) setActiveRow(null);
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to remove application");
    }
  };

  const sources = useMemo(
    () => [...new Set(rows.map((r) => (r.source || "manual").toLowerCase()))],
    [rows],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (statusFilter && String(r.status || "").toLowerCase() !== statusFilter.toLowerCase()) return false;
      if (sourceFilter && String(r.source || "manual").toLowerCase() !== sourceFilter.toLowerCase()) return false;
      if (!q) return true;
      return `${r.title || ""} ${r.company || ""} ${r.notes || ""} ${r.location || ""}`
        .toLowerCase()
        .includes(q);
    });
  }, [rows, search, statusFilter, sourceFilter]);

  return (
    <AppShell>
      <div className="mx-auto max-w-7xl space-y-6 p-4 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-cyan-600 dark:text-cyan-400">
              Application Tracker
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-slate-100 sm:text-3xl">
              Applied Jobs
            </h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Your private application pipeline with status stages, interview dates, personal notes, reminders, and full status history.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/reminders"
              className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition hover:border-cyan-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Reminders
            </Link>
            <Link
              to="/add-job"
              className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-cyan-500"
            >
              + Track New Job
            </Link>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search role, company, location, or notes..."
            className="min-w-[220px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter applications by status"
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="">All Statuses</option>
            {ALL_STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            aria-label="Filter applications by source"
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="">All Sources</option>
            {sources.map((src) => (
              <option key={src} value={src}>{src}</option>
            ))}
          </select>
        </div>

        {loading && <LoadingSkeleton rows={5} />}
        {!loading && error && <ErrorState message={error} onRetry={load} />}
        {!loading && !error && filtered.length === 0 && (
          <EmptyState
            title={rows.length === 0 ? "No applications tracked yet" : "No tracked applications match this filter"}
            hint="Track a Global or Personal job from Matched Jobs, or add one manually."
            actionLabel={rows.length === 0 ? "Add Job" : "Clear Filters"}
            onAction={() => {
              if (rows.length === 0) window.location.assign("/add-job");
              else {
                setSearch("");
                setStatusFilter("");
                setSourceFilter("");
              }
            }}
          />
        )}

        {!loading && !error && filtered.length > 0 && (
          <div className="space-y-3">
            {filtered.map((row) => {
              const url = safeWebUrl(row.sourceUrl);
              const statusesForSelect = ALL_STATUS_OPTIONS.includes(row.status)
                ? ALL_STATUS_OPTIONS
                : [row.status, ...ALL_STATUS_OPTIONS].filter(Boolean);
              return (
                <div
                  key={row.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:shadow-md dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                          {row.title}
                        </h2>
                        <StatusBadge status={row.status || "Applied"} />
                        <SourceBadge source={row.source || "manual"} />
                        {row.matchScore != null && (
                          <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                            {Math.round(row.matchScore)}% match
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                        {row.company}
                        {row.location ? ` · ${row.location}` : ""}
                        {row.remoteType ? ` · ${row.remoteType}` : ""}
                      </p>
                      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500 dark:text-slate-400">
                        <span>Applied: {formatDate(row.appliedDate)}</span>
                        {row.interviewDate && <span>Interview: {row.interviewDate}</span>}
                        {row.notesCount > 0 && <span>{row.notesCount} note{row.notesCount === 1 ? "" : "s"}</span>}
                        {row.remindersCount > 0 && <span>{row.remindersCount} open reminder{row.remindersCount === 1 ? "" : "s"}</span>}
                        {row.historyCount > 0 && <span>{row.historyCount} history event{row.historyCount === 1 ? "" : "s"}</span>}
                      </div>
                      {row.notes && (
                        <p className="line-clamp-2 text-xs text-slate-600 dark:text-slate-400">
                          Note: {row.notes}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={row.status || "Applied"}
                        onChange={(e) => updateRowStatus(row.trackedJobId, e.target.value)}
                        aria-label={`Change status for ${row.title}`}
                        className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {statusesForSelect.map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>

                      <button
                        type="button"
                        onClick={() => setActiveRow(row)}
                        className="rounded-xl bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 dark:bg-cyan-600"
                      >
                        Details &amp; History
                      </button>

                      <Link
                        to={`/edit-job/${row.trackedJobId}`}
                        className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-cyan-400 dark:border-slate-700 dark:text-slate-200"
                      >
                        Edit
                      </Link>

                      <Link
                        to={`/tailor?job=${row.engineJobId ? `engine-${row.engineJobId}` : `tracked-${row.trackedJobId}`}`}
                        className="rounded-xl border border-cyan-200 bg-cyan-50 px-3 py-1.5 text-xs font-semibold text-cyan-800 hover:bg-cyan-100 dark:border-cyan-900 dark:bg-cyan-950/60 dark:text-cyan-300"
                      >
                        Tailor
                      </Link>

                      {url && (
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-cyan-700 dark:border-slate-700 dark:text-slate-300"
                        >
                          Link ↗
                        </a>
                      )}

                      <button
                        type="button"
                        onClick={() => deleteTrackedJob(row.trackedJobId)}
                        className="rounded-xl border border-rose-200 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {activeRow && (
        <ApplicationWorkspaceModal
          row={activeRow}
          onClose={() => setActiveRow(null)}
          onChanged={() => {
            load();
          }}
        />
      )}
    </AppShell>
  );
}

function ApplicationWorkspaceModal({ row, onClose, onChanged }) {
  const [status, setStatus] = useState(row.status || "Applied");
  const [appliedDate, setAppliedDate] = useState(normalizeDateInput(row.appliedDate));
  const [interviewDate, setInterviewDate] = useState(row.interviewDate || "");
  const [summaryNote, setSummaryNote] = useState(row.notes || "");
  const [saving, setSaving] = useState(false);

  const [history, setHistory] = useState([]);
  const [notes, setNotes] = useState([]);
  const [noteCategory, setNoteCategory] = useState("general");
  const [noteContent, setNoteContent] = useState("");
  const [addingNote, setAddingNote] = useState(false);

  const [remTitle, setRemTitle] = useState("");
  const [remDue, setRemDue] = useState("");
  const [remType, setRemType] = useState("follow_up");
  const [addingRem, setAddingRem] = useState(false);

  const fetchSideData = useCallback(async () => {
    try {
      const [histRes, notesRes] = await Promise.all([
        api.get(`/jobs/${row.trackedJobId}/history`),
        api.get(`/notes?trackedJobId=${row.trackedJobId}`),
      ]);
      setHistory(histRes.data?.data || []);
      setNotes(notesRes.data?.data || []);
    } catch {
      // silent
    }
  }, [row.trackedJobId]);

  useEffect(() => {
    fetchSideData();
  }, [fetchSideData]);

  const handleSaveTracking = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.put(`/jobs/${row.trackedJobId}`, {
        status,
        applicationDate: appliedDate || undefined,
        interviewDate: interviewDate || null,
        notes: summaryNote,
      });
      toast.success("Application tracking saved");
      fetchSideData();
      onChanged?.();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to update application");
    } finally {
      setSaving(false);
    }
  };

  const handleAddNote = async (e) => {
    e.preventDefault();
    if (!noteContent.trim()) return;
    setAddingNote(true);
    try {
      await api.post("/notes", {
        trackedJobId: row.trackedJobId,
        category: noteCategory,
        content: noteContent.trim(),
      });
      setNoteContent("");
      toast.success("Private note saved");
      fetchSideData();
      onChanged?.();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to save note");
    } finally {
      setAddingNote(false);
    }
  };

  const handleDeleteNote = async (noteId) => {
    try {
      await api.delete(`/notes/${noteId}`);
      fetchSideData();
      onChanged?.();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to delete note");
    }
  };

  const handleAddReminder = async (e) => {
    e.preventDefault();
    if (!remTitle.trim() || !remDue) return;
    setAddingRem(true);
    try {
      await api.post("/reminders", {
        trackedJobId: row.trackedJobId,
        title: remTitle.trim(),
        type: remType,
        dueAt: new Date(remDue).toISOString(),
      });
      setRemTitle("");
      setRemDue("");
      toast.success("Follow-up reminder scheduled");
      onChanged?.();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to create reminder");
    } finally {
      setAddingRem(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
          <div>
            <h2 className="text-xl font-extrabold text-slate-900 dark:text-slate-100">{row.title}</h2>
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">{row.company}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300"
          >
            Close
          </button>
        </div>

        <div className="mt-5 grid gap-6 md:grid-cols-2">
          {/* Left: Update Application Dates & Status */}
          <form onSubmit={handleSaveTracking} className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Status &amp; Milestones</h3>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Stage</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {ALL_STATUS_OPTIONS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Applied Date</label>
                <input
                  type="date"
                  value={appliedDate}
                  onChange={(e) => setAppliedDate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Interview Date</label>
                <input
                  type="date"
                  value={interviewDate}
                  onChange={(e) => setInterviewDate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">Application Summary Note</label>
              <textarea
                rows={2}
                value={summaryNote}
                onChange={(e) => setSummaryNote(e.target.value)}
                placeholder="Recruiter name, referral, compensation notes..."
                className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="w-full rounded-xl bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Progress"}
            </button>
          </form>

          {/* Right: Follow-Up Reminder */}
          <form onSubmit={handleAddReminder} className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Schedule Follow-Up Reminder</h3>
            <input
              type="text"
              value={remTitle}
              onChange={(e) => setRemTitle(e.target.value)}
              placeholder="e.g. Send thank-you email after interview"
              required
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <select
              value={remType}
              onChange={(e) => setRemType(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="follow_up">Follow-up after applying</option>
              <option value="interview_prep">Interview preparation</option>
              <option value="assessment_deadline">Assessment deadline</option>
              <option value="application_deadline">Application deadline</option>
            </select>
            <input
              type="datetime-local"
              value={remDue}
              onChange={(e) => setRemDue(e.target.value)}
              required
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={addingRem}
              className="w-full rounded-xl bg-slate-950 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-700"
            >
              {addingRem ? "Adding..." : "+ Set Reminder"}
            </button>
          </form>
        </div>

        {/* Private Notes */}
        <div className="mt-6 space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Private Notes ({notes.length})</h3>
          <form onSubmit={handleAddNote} className="flex flex-wrap gap-2">
            <select
              value={noteCategory}
              onChange={(e) => setNoteCategory(e.target.value)}
              className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              {NOTE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </select>
            <input
              type="text"
              value={noteContent}
              onChange={(e) => setNoteContent(e.target.value)}
              placeholder="Write a private prep note, salary expectation, or recruiter detail..."
              className="min-w-[200px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={addingNote}
              className="rounded-xl bg-cyan-600 px-4 py-2 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              {addingNote ? "Adding..." : "Add Note"}
            </button>
          </form>
          {notes.length === 0 ? (
            <p className="text-xs text-slate-400">No private notes attached yet.</p>
          ) : (
            <div className="space-y-2">
              {notes.map((n) => (
                <div key={n.id} className="flex items-start justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800">
                  <div>
                    <span className="mr-2 rounded-full bg-cyan-100 px-2 py-0.5 text-[10px] font-bold uppercase text-cyan-800 dark:bg-cyan-950 dark:text-cyan-300">
                      {n.category}
                    </span>
                    <span className="text-slate-800 dark:text-slate-100">{n.content}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteNote(n.id)}
                    className="text-rose-600 hover:underline dark:text-rose-400"
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Application History Timeline */}
        <div className="mt-6 space-y-2 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Application History ({history.length})</h3>
          {history.length === 0 ? (
            <p className="text-xs text-slate-400">No status history recorded yet.</p>
          ) : (
            <ul className="space-y-2">
              {history.map((h) => (
                <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800">
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    {h.fromStatus ? `${h.fromStatus} → ${h.toStatus}` : `Tracked as ${h.toStatus}`}
                    {h.note ? ` · ${h.note}` : ""}
                  </span>
                  <span className="text-[11px] text-slate-400">{formatDate(h.changedAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export default AppliedJobs;
