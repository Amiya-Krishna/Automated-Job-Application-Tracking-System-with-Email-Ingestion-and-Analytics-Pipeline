import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import ConfirmDialog from "../components/ConfirmDialog";
import { useAuth } from "../context/AuthContext";
import { setAccessToken } from "../utils/auth";
import toast from "react-hot-toast";

function Profile() {
  const { user, endSession } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [skillsText, setSkillsText] = useState("");
  const [experienceYears, setExperienceYears] = useState("");
  const [location, setLocation] = useState("");
  const [remoteType, setRemoteType] = useState("remote");
  const [resumeText, setResumeText] = useState("");
  const [prefilled, setPrefilled] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);

  const [confirmText, setConfirmText] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api
      .get("/profile")
      .then((res) => {
        if (!live) return;
        const p = res.data?.data || {};
        setFullName(p.full_name || "");
        setEmail(p.email || "");
        setSkillsText(Array.isArray(p.skills) ? p.skills.join(", ") : "");
        setExperienceYears(p.experience_years != null ? String(p.experience_years) : "");
        setLocation(p.preferred_location || "");
        setRemoteType(p.preferred_remote_type || "remote");
        setResumeText(p.resume_text || "");
        setPrefilled(Boolean(p.prefilled));
      })
      .catch(() => {
        if (live) toast.error("Failed to load candidate profile");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => { live = false; };
  }, []);

  const handleSaveProfile = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const skills = skillsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      await api.post("/profile", {
        fullName: fullName.trim(),
        email: email.trim(),
        resumeText,
        skills,
        experienceYears: experienceYears ? Number(experienceYears) : null,
        preferredLocation: location.trim(),
        preferredRemoteType: remoteType,
      });
      setPrefilled(false);
      toast.success("Candidate profile saved & matching scores queued");
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to save profile");
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async (e) => {
    e.preventDefault();
    if (newPassword.length < 6) {
      toast.error("New password must be at least 6 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("Passwords do not match");
      return;
    }
    setSavingPassword(true);
    try {
      const res = await api.post("/auth/change-password", {
        currentPassword,
        newPassword,
      });
      if (res.data?.accessToken || res.data?.token) {
        setAccessToken(res.data.accessToken || res.data.token);
      }
      toast.success("Password updated successfully");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to update password");
    } finally {
      setSavingPassword(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleteError("");
    setDeleting(true);
    try {
      await api.delete("/auth/account", {
        data: { password: deletePassword },
        _skipAuthRefresh: true,
      });
      toast.success("Your account has been deleted.");
      endSession();
      navigate("/login", { replace: true });
    } catch (err) {
      setDeleteError(err.response?.data?.message || "Could not delete your account. Please try again.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-cyan-600 dark:text-cyan-400">
              Candidate Profile &amp; Security
            </p>
            <h1 className="mt-1 text-2xl font-extrabold text-slate-900 dark:text-slate-100">
              Profile &amp; Matching Preferences
            </h1>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
              Configure your resume text, skills, and account security settings. Stored privately on your user account ({user?.email}).
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              to="/resumes"
              className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-cyan-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              My Resumes
            </Link>
            <Link
              to="/tailor"
              className="rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-cyan-500"
            >
              Tailor Resume
            </Link>
          </div>
        </div>

        {loading ? (
          <div className="rounded-3xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
            Loading profile...
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-12">
            <form
              onSubmit={handleSaveProfile}
              className="space-y-4 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-7"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Candidate &amp; Resume Details</h2>
                {prefilled && (
                  <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                    Pre-filled from account — save to persist
                  </span>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">Full Name</label>
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">Contact Email</label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">Core Skills (comma-separated)</label>
                <input
                  type="text"
                  value={skillsText}
                  onChange={(e) => setSkillsText(e.target.value)}
                  placeholder="React, Node.js, PostgreSQL, TypeScript, Docker"
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">Experience (years)</label>
                  <input
                    type="number"
                    min="0"
                    max="60"
                    value={experienceYears}
                    onChange={(e) => setExperienceYears(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">Preferred Location</label>
                  <input
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="Bengaluru / Remote"
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">Preferred Workplace</label>
                  <select
                    value={remoteType}
                    onChange={(e) => setRemoteType(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  >
                    <option value="remote">Remote</option>
                    <option value="hybrid">Hybrid</option>
                    <option value="onsite">Onsite</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">Master Resume Text</label>
                <textarea
                  rows={8}
                  value={resumeText}
                  onChange={(e) => setResumeText(e.target.value)}
                  placeholder="Paste your plain-text resume to power TF-IDF matching against incoming roles..."
                  className="mt-1 w-full rounded-2xl border border-slate-200 bg-slate-50 p-3.5 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>

              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-cyan-600 px-6 py-2.5 text-xs font-bold text-white transition hover:bg-cyan-500 disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save Candidate Profile"}
              </button>
            </form>

            <div className="space-y-6 lg:col-span-5">
              {/* Password Change */}
              <form
                onSubmit={handlePasswordChange}
                className="space-y-3 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
              >
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Change Password</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Updating your password revokes older sessions and issues a fresh access token.
                </p>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Current password"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="New password (min 6 chars)"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm new password"
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="w-full rounded-xl bg-slate-950 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-700"
                >
                  {savingPassword ? "Updating..." : "Update Password"}
                </button>
              </form>

              {/* Danger zone */}
              <div className="rounded-3xl border border-rose-200 bg-rose-50/70 p-6 dark:border-rose-900/50 dark:bg-rose-950/20">
                <h2 className="text-base font-bold text-rose-900 dark:text-rose-200">Danger zone</h2>
                <p className="mt-1 text-xs text-rose-800 dark:text-rose-300">
                  Deleting your account is permanent and cannot be undone. Your personal jobs, bookmarks, notes, reminders, and resumes will be erased, while Global catalog jobs are not affected.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmText("");
                    setDeletePassword("");
                    setDeleteError("");
                    setConfirmDeleteOpen(true);
                  }}
                  className="mt-3 rounded-xl border border-rose-300 bg-white px-4 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200"
                >
                  Delete account
                </button>
              </div>
            </div>
          </div>
        )}

        <ConfirmDialog
          open={confirmDeleteOpen}
          title="Delete your account?"
          confirmLabel={deleting ? "Deleting…" : "Delete my account"}
          busy={deleting}
          confirmDisabled={confirmText !== "DELETE" || !deletePassword}
          error={deleteError}
          onConfirm={handleDeleteAccount}
          onCancel={() => !deleting && setConfirmDeleteOpen(false)}
        >
          <p>
            This action is permanent and cannot be undone. Your personal data is deleted while shared Global jobs are not affected.
          </p>
          <div>
            <label htmlFor="delete-confirm-phrase" className="mb-1 block font-semibold text-slate-700 dark:text-slate-200">
              Type DELETE to confirm
            </label>
            <input
              id="delete-confirm-phrase"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="delete-confirm-password" className="mb-1 block font-semibold text-slate-700 dark:text-slate-200">
              Your password
            </label>
            <input
              id="delete-confirm-password"
              type="password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
        </ConfirmDialog>
      </div>
    </AppShell>
  );
}

export default Profile;
