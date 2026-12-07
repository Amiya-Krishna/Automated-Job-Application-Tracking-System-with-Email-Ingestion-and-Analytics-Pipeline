import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api";
import toast from "react-hot-toast";
import { safeWebUrl } from "../utils/links";

const APPLICATION_STATUSES = [
  "Interested",
  "Applied",
  "Interview Scheduled",
  "Assessment",
  "Offer Received",
  "Rejected",
  "Withdrawn",
];

const NOTE_CATEGORIES = [
  { value: "interest", label: "Why interested" },
  { value: "recruiter", label: "Recruiter contact" },
  { value: "prep", label: "Prep notes" },
  { value: "feedback", label: "Interview feedback" },
  { value: "general", label: "General" },
];

const REMINDER_TYPES = [
  { value: "follow_up", label: "Follow up after applying" },
  { value: "interview_prep", label: "Interview preparation" },
  { value: "assessment_deadline", label: "Assessment deadline" },
  { value: "application_deadline", label: "Application deadline" },
];

function formatDetailDeadline(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function JobDetailModal({ jobId, initialOpportunity = null, onClose, onUpdated }) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("Interested");
  const [interviewDate, setInterviewDate] = useState("");
  const [trackNotes, setTrackNotes] = useState("");
  const [savingTrack, setSavingTrack] = useState(false);

  const [noteContent, setNoteContent] = useState("");
  const [noteCategory, setNoteCategory] = useState("general");
  const [savingNote, setSavingNote] = useState(false);

  const [remTitle, setRemTitle] = useState("");
  const [remType, setRemType] = useState("follow_up");
  const [remDue, setRemDue] = useState("");
  const [savingRem, setSavingRem] = useState(false);

  useEffect(() => {
    if (initialOpportunity && !jobId) {
      setDetail({
        id: initialOpportunity.engineJobId || `opp-${initialOpportunity.id}`,
        isPreviewOpportunity: true,
        title: initialOpportunity.title,
        companies: { name: initialOpportunity.company },
        location: initialOpportunity.location,
        remote_type: initialOpportunity.workArrangement,
        workArrangement: initialOpportunity.workArrangement,
        salary_text: initialOpportunity.compensation,
        compensation: initialOpportunity.compensation,
        job_type: initialOpportunity.employmentType,
        employmentType: initialOpportunity.employmentType,
        skills: initialOpportunity.skills || [],
        applicationDeadline: initialOpportunity.applicationDeadline,
        structuredDetails: initialOpportunity.structuredDetails || null,
        source_url: initialOpportunity.applyUrl || initialOpportunity.originalUrl || null,
        applyUrl: initialOpportunity.applyUrl || null,
        applyUrlStatus: initialOpportunity.applyUrlStatus || null,
        description: initialOpportunity.structuredDetails?.overview || initialOpportunity.emailSubject || "",
        visibility: "PRIVATE",
      });
      setLoading(false);
      return;
    }
    if (!jobId) return;
    let live = true;
    setLoading(true);
    api
      .get(`/engine/jobs/${jobId}`)
      .then((res) => {
        if (!live) return;
        const d = res.data?.data;
        setDetail(d);
        if (d?.trackedJob) {
          setStatus(d.trackedJob.status || "Applied");
          setInterviewDate(d.trackedJob.interviewDate || "");
          setTrackNotes(d.trackedJob.notes || "");
        } else {
          setStatus("Interested");
          setInterviewDate("");
          setTrackNotes("");
        }
      })
      .catch((err) => {
        if (!live) return;
        toast.error(err.response?.data?.message || "Failed to load job details");
        onClose();
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => { live = false; };
  }, [jobId, initialOpportunity, onClose]);

  if (!jobId && !initialOpportunity) return null;

  const toggleBookmark = async () => {
    if (!detail) return;
    try {
      if (detail.isBookmarked) {
        await api.delete(`/bookmarks/${detail.id}`);
        setDetail((d) => ({ ...d, isBookmarked: false }));
        toast.success("Removed from Saved Jobs");
      } else {
        await api.post(`/bookmarks/${detail.id}`);
        setDetail((d) => ({ ...d, isBookmarked: true }));
        toast.success("Saved to bookmarks");
      }
      onUpdated?.();
    } catch (err) {
      toast.error(err.response?.data?.message || "Bookmark action failed");
    }
  };

  const saveTracking = async (e) => {
    e.preventDefault();
    setSavingTrack(true);
    try {
      const res = await api.post(`/jobs/track/${detail.id}`, {
        status,
        interviewDate: interviewDate || null,
        notes: trackNotes,
      });
      setDetail((d) => ({ ...d, trackedJob: res.data?.data }));
      toast.success("Application tracking saved");
      onUpdated?.();
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to track job");
    } finally {
      setSavingTrack(false);
    }
  };

  const addNote = async (e) => {
    e.preventDefault();
    if (!noteContent.trim()) return;
    setSavingNote(true);
    try {
      const res = await api.post("/notes", {
        jobId: detail.id,
        category: noteCategory,
        content: noteContent.trim(),
      });
      setDetail((d) => ({ ...d, notes: [res.data.data, ...(d.notes || [])] }));
      setNoteContent("");
      toast.success("Private note added");
      onUpdated?.();
    } catch (err) {
      toast.error(err.response?.data?.message || "Could not save note");
    } finally {
      setSavingNote(false);
    }
  };

  const removeNote = async (id) => {
    try {
      await api.delete(`/notes/${id}`);
      setDetail((d) => ({ ...d, notes: (d.notes || []).filter((n) => n.id !== id) }));
      toast.success("Note removed");
      onUpdated?.();
    } catch {
      toast.error("Failed to remove note");
    }
  };

  const addReminder = async (e) => {
    e.preventDefault();
    if (!remTitle.trim() || !remDue) return;
    setSavingRem(true);
    try {
      const res = await api.post("/reminders", {
        jobId: detail.id,
        title: remTitle.trim(),
        type: remType,
        dueAt: new Date(remDue).toISOString(),
      });
      setDetail((d) => ({ ...d, reminders: [...(d.reminders || []), res.data.data] }));
      setRemTitle("");
      setRemDue("");
      toast.success("Follow-up reminder scheduled");
      onUpdated?.();
    } catch (err) {
      toast.error(err.response?.data?.message || "Could not create reminder");
    } finally {
      setSavingRem(false);
    }
  };

  const toggleReminderComplete = async (r) => {
    try {
      const res = await api.patch(`/reminders/${r.id}`, { completed: !r.completedAt });
      setDetail((d) => ({
        ...d,
        reminders: (d.reminders || []).map((x) => (x.id === r.id ? res.data.data : x)),
      }));
      onUpdated?.();
    } catch {
      toast.error("Failed to update reminder");
    }
  };

  const postingUrl = detail ? safeWebUrl(detail.applyUrl || detail.source_url) : null;
  const isGlobal = detail ? (detail.visibility || (detail.owner_user_id ? "PRIVATE" : "GLOBAL")) === "GLOBAL" : true;
  const sd = detail?.structuredDetails || {};
  const jd = sd.jobDetails || {};
  const requiredSkills = Array.isArray(sd.requiredSkills) && sd.requiredSkills.length ? sd.requiredSkills : (detail?.skills || []);
  const qualifications = Array.isArray(sd.qualificationsAndEligibility) ? sd.qualificationsAndEligibility : [];
  const responsibilities = Array.isArray(sd.responsibilities) ? sd.responsibilities : [];
  const requiredDocuments = Array.isArray(sd.requiredDocuments) ? sd.requiredDocuments : [];
  const benefitsAndPerks = Array.isArray(sd.benefitsAndPerks) ? sd.benefitsAndPerks : [];
  const workArrangement = sd.workArrangement || detail?.workArrangement || detail?.remote_type || null;
  const compensation = sd.compensation || detail?.compensation || detail?.salary_text || null;
  const additionalInformation = Array.isArray(sd.additionalInformation) ? sd.additionalInformation : [];
  const overviewText = sd.overview || (!responsibilities.length && !qualifications.length ? detail?.description : null);
  const deadlineFormatted = formatDetailDeadline(detail?.applicationDeadline || jd.applicationDeadline);
  const jobDetailsMeta = [
    { label: "Employment Type", value: jd.employmentType || detail?.employmentType || detail?.job_type },
    { label: "Experience Level", value: jd.experienceLevel || detail?.experience_level },
    { label: "Location", value: jd.location || detail?.location },
    { label: "Duration", value: jd.duration },
    { label: "Openings", value: jd.openings },
    { label: "Department", value: jd.department },
    { label: "Application Deadline", value: deadlineFormatted },
  ].filter((item) => item.value);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Job details"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-[28px] border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900 sm:p-8">
        {loading || !detail ? (
          <div className="space-y-4">
            <div className="h-8 w-2/3 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            <div className="h-32 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
          </div>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4 dark:border-slate-800">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${isGlobal ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300"}`}>
                    {isGlobal ? "Global Job" : "Personal Job"}
                  </span>
                  {detail.remote_type && (
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold capitalize text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {detail.remote_type}
                    </span>
                  )}
                  {detail.salary_text && (
                    <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      {detail.salary_text}
                    </span>
                  )}
                </div>
                <h2 className="mt-2 text-2xl font-black text-slate-900 dark:text-slate-100">{detail.title}</h2>
                <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                  {[detail.companies?.name, detail.location, detail.experience_level, detail.job_type].filter(Boolean).join(" · ")}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!detail.isPreviewOpportunity && (
                  <button
                    type="button"
                    onClick={toggleBookmark}
                    className={`rounded-xl border px-3 py-2 text-xs font-bold ${
                      detail.isBookmarked
                        ? "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                        : "border-slate-200 text-slate-700 dark:border-slate-700 dark:text-slate-200"
                    }`}
                  >
                    {detail.isBookmarked ? "★ Saved" : "☆ Save"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close modal"
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {postingUrl && (
                <a
                  href={postingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-xl bg-slate-950 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-cyan-600"
                >
                  Apply Now (External) ↗
                </a>
              )}
              {!detail.isPreviewOpportunity && (
                <Link
                  to={`/tailor?job=engine-${detail.id}`}
                  className="rounded-xl border border-cyan-200 bg-cyan-50 px-4 py-2 text-xs font-semibold text-cyan-800 hover:bg-cyan-100 dark:border-cyan-900 dark:bg-cyan-950/50 dark:text-cyan-300"
                >
                  Tailor Resume for this Role
                </Link>
              )}
            </div>

            {/* 1. Overview & Job Details */}
            {(overviewText || jobDetailsMeta.length > 0) && (
              <section aria-label="Overview" className="space-y-3">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Overview</p>
                {jobDetailsMeta.length > 0 && (
                  <div className="grid grid-cols-1 gap-2 rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 sm:grid-cols-2 lg:grid-cols-3 dark:border-slate-800 dark:bg-slate-800/40">
                    {jobDetailsMeta.map((m) => (
                      <div key={m.label}>
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{m.label}</p>
                        <p className="text-xs font-bold text-slate-800 dark:text-slate-200">{m.value}</p>
                      </div>
                    ))}
                  </div>
                )}
                {overviewText && (
                  <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-2xl border border-slate-100 bg-slate-50 p-4 text-sm leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                    {overviewText}
                  </div>
                )}
              </section>
            )}

            {/* 2. Required Skills */}
            {requiredSkills.length > 0 && (
              <section aria-label="Required Skills">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Required Skills</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {requiredSkills.map((s) => (
                    <span key={s} className="rounded-full bg-cyan-50 px-2.5 py-1 text-xs font-semibold text-cyan-800 ring-1 ring-cyan-200 dark:bg-cyan-950/60 dark:text-cyan-200 dark:ring-cyan-900">
                      {s}
                    </span>
                  ))}
                </div>
              </section>
            )}

            {/* 3. Qualifications and Eligibility */}
            {qualifications.length > 0 && (
              <section aria-label="Qualifications and Eligibility">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Qualifications and Eligibility</p>
                <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-slate-700 dark:text-slate-300">
                  {qualifications.map((q) => (
                    <li key={q}>{q}</li>
                  ))}
                </ul>
              </section>
            )}

            {/* 4. Responsibilities */}
            {responsibilities.length > 0 && (
              <section aria-label="Responsibilities">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Responsibilities</p>
                <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-slate-700 dark:text-slate-300">
                  {responsibilities.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </section>
            )}

            {/* 5. Required Documents */}
            {requiredDocuments.length > 0 && (
              <section aria-label="Required Documents">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Required Documents</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {requiredDocuments.map((d) => (
                    <span key={d} className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900">
                      {d}
                    </span>
                  ))}
                </div>
              </section>
            )}

            {/* 6. Benefits and Perks */}
            {benefitsAndPerks.length > 0 && (
              <section aria-label="Benefits and Perks">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Benefits and Perks</p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {benefitsAndPerks.map((b) => (
                    <span key={b} className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900">
                      {b}
                    </span>
                  ))}
                </div>
              </section>
            )}

            {/* 7. Work Arrangement & 8. Compensation */}
            {(workArrangement || compensation) && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {workArrangement && (
                  <section aria-label="Work Arrangement" className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-800/40">
                    <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Work Arrangement</p>
                    <p className="mt-1 text-sm font-semibold text-slate-800 dark:text-slate-100">{workArrangement}</p>
                  </section>
                )}
                {compensation && (
                  <section aria-label="Compensation" className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-800/40">
                    <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Compensation</p>
                    <p className="mt-1 text-sm font-semibold text-emerald-700 dark:text-emerald-300">{compensation}</p>
                  </section>
                )}
              </div>
            )}

            {/* 9. Additional Information */}
            {additionalInformation.length > 0 && (
              <section aria-label="Additional Information">
                <p className="text-xs font-bold uppercase tracking-wide text-slate-400">Additional Information</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-600 dark:text-slate-300">
                  {additionalInformation.map((info) => (
                    <li key={info}>{info}</li>
                  ))}
                </ul>
              </section>
            )}

            {/* Track Application */}
            {!detail.isPreviewOpportunity && (
            <form onSubmit={saveTracking} className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-800/40">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Track Application</h3>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                >
                  {APPLICATION_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                <input
                  type="date"
                  value={interviewDate}
                  onChange={(e) => setInterviewDate(e.target.value)}
                  aria-label="Interview date"
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
              <textarea
                rows={2}
                value={trackNotes}
                onChange={(e) => setTrackNotes(e.target.value)}
                placeholder="Application summary or referral info..."
                className="mt-2 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={savingTrack}
                className="mt-2 rounded-xl bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                {savingTrack ? "Saving..." : detail.trackedJob ? "Update Application" : "Start Tracking"}
              </button>
            </form>
            )}

            {/* Private Notes & Follow-up Reminders */}
            {!detail.isPreviewOpportunity && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Private Notes</h3>
                <form onSubmit={addNote} className="mt-2 space-y-2">
                  <select
                    value={noteCategory}
                    onChange={(e) => setNoteCategory(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {NOTE_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                  <textarea
                    rows={2}
                    value={noteContent}
                    onChange={(e) => setNoteContent(e.target.value)}
                    placeholder="Add private notes (only visible to you)..."
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  <button
                    type="submit"
                    disabled={savingNote || !noteContent.trim()}
                    className="rounded-xl bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 dark:bg-slate-700"
                  >
                    {savingNote ? "Adding..." : "+ Add Private Note"}
                  </button>
                </form>
                <ul className="mt-3 space-y-2">
                  {(detail.notes || []).map((n) => (
                    <li key={n.id} className="rounded-xl bg-slate-50 p-2.5 text-xs dark:bg-slate-800/60">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold uppercase tracking-wide text-cyan-700 dark:text-cyan-400">{n.category}</span>
                        <button type="button" onClick={() => removeNote(n.id)} className="text-rose-600 hover:underline">Delete</button>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-slate-700 dark:text-slate-200">{n.content}</p>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Follow-up Reminders</h3>
                <form onSubmit={addReminder} className="mt-2 space-y-2">
                  <input
                    value={remTitle}
                    onChange={(e) => setRemTitle(e.target.value)}
                    placeholder="e.g. Follow up with hiring manager"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={remType}
                      onChange={(e) => setRemType(e.target.value)}
                      className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      {REMINDER_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                    <input
                      type="datetime-local"
                      value={remDue}
                      onChange={(e) => setRemDue(e.target.value)}
                      className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingRem || !remTitle.trim() || !remDue}
                    className="rounded-xl bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 dark:bg-slate-700"
                  >
                    {savingRem ? "Scheduling..." : "+ Add Reminder"}
                  </button>
                </form>
                <ul className="mt-3 space-y-2">
                  {(detail.reminders || []).map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 p-2.5 text-xs dark:bg-slate-800/60">
                      <div>
                        <p className={`font-semibold ${r.completedAt ? "line-through text-slate-400" : "text-slate-800 dark:text-slate-200"}`}>{r.title}</p>
                        <p className="text-[11px] text-slate-400">{new Date(r.dueAt).toLocaleString()}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleReminderComplete(r)}
                        className="rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
                      >
                        {r.completedAt ? "Reopen" : "Done"}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default JobDetailModal;
