import AppShell from "../components/AppShell";
import UserManagement from "../components/UserManagement";
import { useAuth } from "../context/AuthContext";

function AdminUsers() {
  const { user } = useAuth();
  return (
    <AppShell>
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <span className="inline-flex rounded-full bg-rose-100 px-3.5 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-rose-800 dark:bg-rose-950 dark:text-rose-300">
          Accounts
        </span>
        <h1 className="mt-2.5 text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100 sm:text-3xl">
          User Management
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-slate-600 dark:text-slate-300">
          Manage user and administrator accounts, enforce access status, and maintain clean role separation.
        </p>
        <UserManagement currentUserId={user?.id} />
      </div>
    </AppShell>
  );
}

export default AdminUsers;
