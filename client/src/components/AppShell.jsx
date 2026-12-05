import Navbar from "./Navbar";

function AppShell({ children }) {
  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-slate-50 dark:bg-slate-950">
      <Navbar />
      <main className="min-w-0 lg:pl-64">{children}</main>
    </div>
  );
}

export default AppShell;
