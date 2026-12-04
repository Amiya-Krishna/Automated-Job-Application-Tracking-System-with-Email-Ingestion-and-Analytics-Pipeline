import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import api from "../api";
import AppShell from "../components/AppShell";
import ConfirmDialog from "../components/ConfirmDialog";
import { useAuth } from "../context/AuthContext";
import { setAccessToken } from "../utils/auth";
import toast from "react-hot-toast";

function AdminProfile() {
  const { endSession, restore } = useAuth();
  const navigate = useNavigate();

  const [profile, setProfile] = useState(null);
  const [form, setForm] = useState({ name: "", email: "" });
  const [pwForm, setPwForm] = useState({ currentPassword: "", newPassword: "", confirmPassword: "" });
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isChangingPw, setIsChangingPw] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  useEffect(() => {
    const load = async () => {
      try {
        const res = await api.get("/admin/profile");
        const p = res.data?.data;
        setProfile(p);
        if (p) setForm({ name: p.name || "", email: p.email || "" });
      } catch (err) {
        toast.error(err.response?.data?.message || "Failed to load admin profile");
      } finally {
        setIsLoading(false);
      }
    };
    load();
  }, []);

  const saveProfile = async (e) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const res = await api.patch("/admin/profile", {
        name: form.name.trim(),
        email: form.email.trim(),
      });
      setProfile((prev) => ({ ...prev, ...res.data?.data }));
      await restore?.();
      toast.success("Admin profile updated");
    } catch (err) {
      toast.error(err.response?.data?.message || "Failed to update profile");
    } finally {
      setIsSaving(false);
    }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    if (pwForm.newPassword.length < 6) {
      toast.error("New password must be at least 6 characters");
      return;
    }
    if (pwForm.newPassword !== pwForm.confirmPassword) {
      toast.error("New passwords do not match");
      return;
    }
    setIsChangingPw(true);
    try {
      const res = await api.post("/auth/change-password", {
        currentPassword: pwForm.currentPassword,
        newPassword: pwForm.newPassword,
      });
      if (res.data?.accessToken || res.data?.token) {
        setAccessToken(res.data.accessToken || res.data.token);
      }
      setPwForm({ currentPassword: "", newPassword: "", confirmPassword: "" });
      toast.success("Password updated");
    } catch (err) {
      toast.error(err.response?.data?.message || "Could not change password");
    } finally {
      setIsChangingPw(false);
    }
  };

  const handleDeleteAccount = async () => {
    setIsDeleting(true);
    setDeleteError("");
    try {
      await api.delete("/auth/account", { data: { password: deletePassword }, _skipAuthRefresh: true });
      endSession();
      toast.success("Account deleted");
      navigate("/login", { replace: true });
    } catch (err) {
      setDeleteError(err.response?.data?.message || "Could not delete account");
      setIsDeleting(false);
    }
  };

  const initials = (profile?.name || profile?.email || "AD")
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <AppShell>
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
        <span className="inline-flex rounded-full bg-rose-100 px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-rose-800 dark:bg-rose-950 dark:text-rose-300">
          Administrator Account
        </span>
        <h1 className="mt-2.5 text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
          Admin Profile
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
          Manage your administrator identity and security credentials. Candidate career profiles and resumes are strictly excluded from admin accounts.
        </p>

        {isLoading ? (
          <div className="mt-6 space-y-4">
            <div className="h-32 animate-pulse rounded-[28px] bg-slate-200/70 dark:bg-slate-800" />
            <div className="h-64 animate-pulse rounded-[28px] bg-slate-200/70 dark:bg-slate-800" />
          </div>
        ) : (
          <div className="mt-6 space-y-6">
            {/* Identity Header Card */}
            <section className="flex flex-col gap-5 rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-4">
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-slate-900 to-cyan-700 text-xl font-black text-white shadow-md">
                  {initials}
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">{profile?.name || "Administrator"}</h2>
                    <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-bold uppercase text-rose-800 dark:bg-rose-950 dark:text-rose-300">
                      {profile?.role || "admin"}
                    </span>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${profile?.status === "BLOCKED" ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"}`}>
                      {profile?.status || "ACTIVE"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{profile?.email}</p>
                  <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
                    Member since {profile?.createdAt ? new Date(profile.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) : "—"}
                  </p>
                </div>
              </div>
            </section>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {/* Edit Account Details */}
              <section className="rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Account Details</h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Update your display name or login email.</p>

                <form className="mt-5 space-y-4" onSubmit={saveProfile}>
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Full Name</label>
                    <input
                      required
                      value={form.name}
                      onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                      className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Email Address</label>
                    <input
                      type="email"
                      required
                      value={form.email}
                      onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))}
                      className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="rounded-2xl bg-slate-950 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60 dark:bg-cyan-600 dark:hover:bg-cyan-500"
                  >
                    {isSaving ? "Saving..." : "Save changes"}
                  </button>
                </form>
              </section>

              {/* Change Password */}
              <section className="rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Change Password</h2>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Changing your password rotates active session tokens.</p>

                <form className="mt-5 space-y-4" onSubmit={changePassword}>
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Current Password</label>
                    <input
                      type="password"
                      required
                      value={pwForm.currentPassword}
                      onChange={(e) => setPwForm((prev) => ({ ...prev, currentPassword: e.target.value }))}
                      className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">New Password</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={pwForm.newPassword}
                      onChange={(e) => setPwForm((prev) => ({ ...prev, newPassword: e.target.value }))}
                      className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">Confirm New Password</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={pwForm.confirmPassword}
                      onChange={(e) => setPwForm((prev) => ({ ...prev, confirmPassword: e.target.value }))}
                      className="w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none focus:border-cyan-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isChangingPw}
                    className="rounded-2xl border border-slate-200 bg-slate-50 px-5 py-3 text-sm font-semibold text-slate-900 transition hover:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  >
                    {isChangingPw ? "Updating..." : "Update password"}
                  </button>
                </form>
              </section>
            </div>

            {/* Account Security Information */}
            <section className="rounded-[28px] border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Security &amp; Data Isolation</h2>
              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="rounded-2xl bg-slate-50 p-4 dark:bg-slate-800/60">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Active Sessions</p>
                  <p className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
                    {profile?.security?.activeSessions ?? 0}
                  </p>
                </div>
                <div className="rounded-2xl bg-slate-50 p-4 dark:bg-slate-800/60">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Token Version</p>
                  <p className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
                    v{profile?.security?.tokenVersion ?? 0}
                  </p>
                </div>
                <div className="rounded-2xl bg-slate-50 p-4 dark:bg-slate-800/60">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Career Profile Data</p>
                  <p className="mt-1 text-sm font-bold text-emerald-700 dark:text-emerald-400">
                    Isolated (Not stored)
                  </p>
                </div>
              </div>
            </section>

            {/* Danger Zone */}
            <section className="rounded-[28px] border border-rose-200 bg-white p-6 shadow-sm dark:border-rose-900 dark:bg-slate-900">
              <h2 className="text-lg font-bold text-rose-700 dark:text-rose-400">Danger zone</h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                Permanently delete your administrator account (blocked automatically if you are the last active admin). Global jobs you published remain available to users.
              </p>
              <button type="button" onClick={() => setDeleteOpen(true)} className="tt-btn tt-btn--danger mt-4">
                Delete account
              </button>
            </section>
          </div>
        )}

        <ConfirmDialog
          open={deleteOpen}
          title="Delete your account?"
          confirmLabel={isDeleting ? "Deleting…" : "Delete my account"}
          busy={isDeleting}
          confirmDisabled={confirmText !== "DELETE" || !deletePassword}
          error={deleteError}
          onConfirm={handleDeleteAccount}
          onCancel={() => !isDeleting && setDeleteOpen(false)}
        >
          <p>This permanently removes your account. Global catalog jobs are preserved.</p>
          <div>
            <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-200">Type DELETE to confirm</label>
            <input
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-200">Your password</label>
            <input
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

export default AdminProfile;
