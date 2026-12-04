import Navbar from "./Navbar";

function AppShell({ children }) {
  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950">
      <Navbar />
      <main className="lg:pl-64">{children}</main>
    </div>
  );
}

export default AppShell;
