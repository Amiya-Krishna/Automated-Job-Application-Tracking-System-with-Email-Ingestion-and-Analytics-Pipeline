import { Link, useLocation, useNavigate } from "react-router-dom";
import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext";
import toast from "react-hot-toast";
import ThemeToggle from "./ThemeToggle";
import NotificationBell from "./NotificationBell";

const USER_NAV_GROUPS = [
  {
    label: "Workspace",
    items: [
      { to: "/dashboard", label: "Overview", icon: "◈" },
      { to: "/matched-jobs", label: "Matched Jobs", icon: "✦" },
      { to: "/saved-jobs", label: "Saved Jobs", icon: "★" },
      { to: "/applied-jobs", label: "Applied Jobs", icon: "✓" },
      { to: "/jobs/history", label: "Job History", icon: "◷" },
      { to: "/reminders", label: "Reminders", icon: "⏰" },
    ],
  },
  {
    label: "Career & Tools",
    items: [
      { to: "/resumes", label: "Resumes", icon: "▤" },
      { to: "/tailor", label: "Tailor Resume", icon: "✎" },
      { to: "/analytics", label: "Analytics", icon: "◔" },
      { to: "/integrations", label: "Integrations", icon: "⇄" },
    ],
  },
  {
    label: "Directory",
    items: [
      { to: "/companies", label: "Companies", icon: "◫" },
      { to: "/sources", label: "Sources", icon: "◎" },
      { to: "/profile", label: "Profile", icon: "◉" },
    ],
  },
];

const ADMIN_NAV_GROUPS = [
  {
    label: "Administration",
    items: [
      { to: "/admin", label: "Overview", icon: "◈" },
      { to: "/admin/users", label: "User Management", icon: "⚑" },
      { to: "/admin/matched-jobs", label: "Matched Jobs", icon: "✦" },
      { to: "/jobs/history", label: "Job History", icon: "◷" },
      { to: "/job-discovery", label: "Job Discovery", icon: "⌕" },
    ],
  },
  {
    label: "Catalog & Ingestion",
    items: [
      { to: "/companies", label: "Companies", icon: "◫" },
      { to: "/sources", label: "Sources", icon: "◎" },
      { to: "/integrations", label: "Email Import", icon: "⇄" },
    ],
  },
  {
    label: "Account",
    items: [
      { to: "/admin/profile", label: "Profile", icon: "◉" },
    ],
  },
];

function NavList({ groups, isActive, onNavigate, isAdmin, ctaTo, ctaLabel }) {
  return (
    <div className="flex flex-1 flex-col justify-between gap-6 overflow-y-auto px-3 py-4">
      <div className="space-y-5">
        <Link
          to={ctaTo}
          onClick={onNavigate}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-cyan-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-cyan-500"
        >
          <span>+</span>
          <span>{ctaLabel}</span>
        </Link>

        {groups.map((group) => (
          <div key={group.label}>
            <p className="px-3 text-[11px] font-bold uppercase tracking-[0.18em] text-slate-400 dark:text-slate-500">
              {group.label}
            </p>
            <div className="mt-1.5 space-y-1">
              {group.items.map((item) => {
                const active = isActive(item.to);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={onNavigate}
                    className={`flex min-h-10 items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-semibold transition ${
                      active
                        ? "bg-slate-950 text-white dark:bg-cyan-600 dark:text-white"
                        : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                    }`}
                  >
                    <span className="w-4 text-center text-xs opacity-80" aria-hidden="true">
                      {item.icon}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {isAdmin && (
        <div className="rounded-2xl border border-rose-200/70 bg-rose-50/70 px-3 py-2.5 text-xs text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
          <p className="font-bold">Admin Mode</p>
          <p className="mt-0.5 text-[11px] opacity-80">Jobs you add are published globally to all users.</p>
        </div>
      )}
    </div>
  );
}

function Navbar() {
  const location = useLocation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const { logout: endSession, isAdmin, user } = useAuth(false);

  const groups = isAdmin ? ADMIN_NAV_GROUPS : USER_NAV_GROUPS;
  const homePath = isAdmin ? "/admin" : "/dashboard";
  const ctaTo = isAdmin ? "/admin/add-job" : "/add-job";
  const ctaLabel = isAdmin ? "Add Global Job" : "Add Job";

  const logout = async () => {
    await endSession();
    toast.success("Signed out");
    navigate("/login");
  };

  const isActive = (to) => location.pathname === to;

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  const initials = (user?.name || user?.email || "TT")
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <>
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-40 lg:flex lg:w-64 lg:flex-col lg:border-r lg:border-slate-200/80 lg:bg-white lg:dark:border-slate-800 lg:dark:bg-slate-900">
        <div className="flex h-16 items-center justify-between border-b border-slate-100 px-4 dark:border-slate-800">
          <Link to={homePath} className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-950 text-sm font-black text-white dark:bg-cyan-600">
              TT
            </span>
            <span className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100">
              TrackTrail
            </span>
          </Link>
          {isAdmin && (
            <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-rose-800 dark:bg-rose-950 dark:text-rose-300">
              Admin
            </span>
          )}
        </div>

        <NavList
          groups={groups}
          isActive={isActive}
          onNavigate={undefined}
          isAdmin={isAdmin}
          ctaTo={ctaTo}
          ctaLabel={ctaLabel}
        />

        <div className="border-t border-slate-100 p-3 dark:border-slate-800">
          <div className="mb-2 flex items-center gap-2.5 rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-800/60">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-bold text-white dark:bg-slate-700">
              {initials}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-bold text-slate-900 dark:text-slate-100">
                {user?.name || (isAdmin ? "Administrator" : "Candidate")}
              </p>
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {user?.email || ""}
              </p>
            </div>
          </div>
          <button
            onClick={logout}
            className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600 dark:border-slate-700 dark:text-slate-300 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-400"
          >
            Logout
          </button>
        </div>
      </aside>

      {/* Top Utility Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/85 backdrop-blur dark:border-slate-800 dark:bg-slate-900/85 lg:pl-64">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3 lg:hidden">
            <Link to={homePath} className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-950 text-sm font-black text-white dark:bg-cyan-600">
                TT
              </span>
              <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
                TrackTrail
              </span>
            </Link>
            {isAdmin && (
              <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-rose-800 dark:bg-rose-950 dark:text-rose-300">
                Admin
              </span>
            )}
          </div>

          <div className="hidden items-center gap-2 lg:flex">
            <span className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-400 dark:text-slate-500">
              {isAdmin ? "Admin Control Center" : "Job Search Workspace"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <ThemeToggle />
            <NotificationBell />
            <button
              type="button"
              onClick={logout}
              className="hidden rounded-full border border-slate-200 px-3.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-600 dark:border-slate-700 dark:text-slate-300 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-400 sm:inline-flex lg:hidden"
            >
              Logout
            </button>
            <button
              type="button"
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-700 dark:border-slate-700 dark:text-slate-200 lg:hidden"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label="Toggle menu"
              aria-expanded={menuOpen}
            >
              <span className="text-lg">{menuOpen ? "✕" : "☰"}</span>
            </button>
          </div>
        </div>

        {/* Mobile / Tablet Drawer Menu */}
        {menuOpen && (
          <div className="max-h-[80vh] overflow-y-auto border-t border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900 lg:hidden">
            <NavList
              groups={groups}
              isActive={isActive}
              onNavigate={() => setMenuOpen(false)}
              isAdmin={isAdmin}
              ctaTo={ctaTo}
              ctaLabel={ctaLabel}
            />
            <div className="border-t border-slate-100 pt-2 dark:border-slate-800">
              <button
                onClick={logout}
                className="w-full rounded-xl px-4 py-2.5 text-left text-sm font-semibold text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
              >
                Logout
              </button>
            </div>
          </div>
        )}
      </header>
    </>
  );
}

export default Navbar;
