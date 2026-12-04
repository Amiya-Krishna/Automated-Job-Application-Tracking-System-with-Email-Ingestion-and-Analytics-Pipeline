import { useState } from "react";
import { useNavigate } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import toast from "react-hot-toast";

const REMOTE_TYPES = ["remote", "hybrid", "onsite"];
const EXPERIENCE_LEVELS = ["Internship", "Entry", "Mid", "Senior", "Lead"];
const JOB_TYPES = ["Full-time", "Part-time", "Contract", "Internship", "Freelance"];

function AdminJobForm() {
  const navigate = useNavigate();
  const [form, setForm] = useState({
    title: "",
    company: "",
    location: "",
    remoteType: "",
    experienceLevel: "",
    jobType: "",
    salaryText: "",
    skills: "",
    sourceUrl: "",
    description: "",
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  const onChange = (field) => (e) => setForm((prev) => ({ ...prev, [field]: e.target.value }));

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.title.trim() || !form.company.trim()) {
      toast.error("Job title and company are required");
      return;
    }
    setIsSubmitting(true);
    try {
      await api.post("/admin/jobs", {
        ...form,
        title: form.title.trim(),
        company: form.company.trim(),
        skills: form.skills.split(",").map((s) => s.trim()).filter(Boolean),
        sourceName: "manual",
      });
      toast.success("Global job published for all users");
      navigate("/admin/matched-jobs");
    } catch (err) {
      toast.error(err.response?.data?.message || "Could not publish job");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 lg:px-8">
        <button
          type="button"
          onClick={() => navigate("/admin/matched-jobs")}
          className="mb-5 text-sm font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
        >
          ← Back to Admin Matched Jobs
        </button>

        <div className="rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-8">
          <span className="inline-flex rounded-full bg-emerald-100 px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
            Global Job Posting
          </span>
          <h1 className="mt-3 text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100">
            Publish a global job
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            Jobs created by an administrator are immediately visible to every registered user in their workspace.
          </p>

          <form className="mt-6 space-y-5" onSubmit={handleSubmit}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Job Title *</label>
                <input
                  required
                  value={form.title}
                  onChange={onChange("title")}
                  placeholder="e.g. Senior Backend Engineer"
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Company *</label>
                <input
                  required
                  value={form.company}
                  onChange={onChange("company")}
                  placeholder="e.g. Stripe"
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Location</label>
                <input
                  value={form.location}
                  onChange={onChange("location")}
                  placeholder="e.g. Bengaluru / Remote"
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Work Mode</label>
                <select
                  value={form.remoteType}
                  onChange={onChange("remoteType")}
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="">Unspecified</option>
                  {REMOTE_TYPES.map((r) => <option key={r} value={r}>{r.charAt(0).toUpperCase() + r.slice(1)}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Salary / Stipend</label>
                <input
                  value={form.salaryText}
                  onChange={onChange("salaryText")}
                  placeholder="e.g. ₹18–24 LPA"
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Experience Level</label>
                <select
                  value={form.experienceLevel}
                  onChange={onChange("experienceLevel")}
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="">Unspecified</option>
                  {EXPERIENCE_LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Job Type</label>
                <select
                  value={form.jobType}
                  onChange={onChange("jobType")}
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="">Unspecified</option>
                  {JOB_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Skills (comma separated)</label>
                <input
                  value={form.skills}
                  onChange={onChange("skills")}
                  placeholder="Node.js, PostgreSQL, React"
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Posting URL</label>
                <input
                  type="url"
                  value={form.sourceUrl}
                  onChange={onChange("sourceUrl")}
                  placeholder="https://company.com/careers/role"
                  className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Job Description</label>
              <textarea
                rows={6}
                value={form.description}
                onChange={onChange("description")}
                placeholder="Paste job responsibilities and qualifications so matching can score candidates..."
                className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="submit"
                disabled={isSubmitting}
                className="flex-1 rounded-2xl bg-slate-950 px-5 py-3.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60 dark:bg-cyan-600 dark:hover:bg-cyan-500"
              >
                {isSubmitting ? "Publishing..." : "Publish Global Job"}
              </button>
              <button
                type="button"
                onClick={() => navigate("/admin/matched-jobs")}
                className="rounded-2xl border border-slate-200 px-5 py-3.5 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      </div>
    </AppShell>
  );
}

export default AdminJobForm;
