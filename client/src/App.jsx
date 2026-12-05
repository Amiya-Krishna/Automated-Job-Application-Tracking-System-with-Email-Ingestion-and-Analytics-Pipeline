import { lazy, Suspense } from "react";
import { Routes, Route } from "react-router-dom";
import ProtectedRoute from "./components/ProtectedRoute";
import AdminRoute from "./components/AdminRoute";
import UserRoute from "./components/UserRoute";

const Landing = lazy(() => import("./pages/Landing"));
const Login = lazy(() => import("./pages/Login"));
const Register = lazy(() => import("./pages/Register"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));

// Admin Panel pages
const Admin = lazy(() => import("./pages/Admin"));
const AdminUsers = lazy(() => import("./pages/AdminUsers"));
const AdminMatchedJobs = lazy(() => import("./pages/AdminMatchedJobs"));
const AdminJobForm = lazy(() => import("./pages/AdminJobForm"));
const AdminProfile = lazy(() => import("./pages/AdminProfile"));
const JobDiscovery = lazy(() => import("./pages/JobDiscovery"));

// User Panel pages
const Dashboard = lazy(() => import("./pages/Dashboard"));
const MatchedJobs = lazy(() => import("./pages/MatchedJobs"));
const SavedJobs = lazy(() => import("./pages/SavedJobs"));
const AppliedJobs = lazy(() => import("./pages/AppliedJobs"));
const Reminders = lazy(() => import("./pages/Reminders"));
const JobForm = lazy(() => import("./pages/JobForm"));
const Profile = lazy(() => import("./pages/Profile"));
const Analytics = lazy(() => import("./pages/Analytics"));
const EngineApplications = lazy(() => import("./pages/EngineApplications"));
const ResumeTailoring = lazy(() => import("./pages/ResumeTailoring"));
const ResumeVersions = lazy(() => import("./pages/ResumeVersions"));

// Shared role-aware pages
const Companies = lazy(() => import("./pages/Companies"));
const Sources = lazy(() => import("./pages/Sources"));
const Integrations = lazy(() => import("./pages/Integrations"));
const JobHistory = lazy(() => import("./pages/JobHistory"));

const NotFound = lazy(() => import("./pages/NotFound"));

function RouteFallback() {
  return (
    <main className="grid min-h-screen place-items-center bg-slate-50 text-sm font-semibold text-slate-500 dark:bg-slate-950 dark:text-slate-400">
      Loading page…
    </main>
  );
}

function App() {
  return (
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          {/* Public */}
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<Login />} />
          <Route path="/login/:role" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />

          {/* Admin Panel (strictly Admin-only; Applied Jobs / Resume / separate Analytics removed) */}
          <Route path="/admin" element={<AdminRoute><Admin /></AdminRoute>} />
          <Route path="/admin/users" element={<AdminRoute><AdminUsers /></AdminRoute>} />
          <Route path="/admin/matched-jobs" element={<AdminRoute><AdminMatchedJobs /></AdminRoute>} />
          <Route path="/admin/add-job" element={<AdminRoute><AdminJobForm /></AdminRoute>} />
          <Route path="/admin/profile" element={<AdminRoute><AdminProfile /></AdminRoute>} />
          <Route path="/job-discovery" element={<AdminRoute><JobDiscovery /></AdminRoute>} />

          {/* User Panel (Admins redirect to their equivalent Admin Panel route) */}
          <Route path="/dashboard" element={<UserRoute adminFallback="/admin"><Dashboard /></UserRoute>} />
          <Route path="/matched-jobs" element={<UserRoute adminFallback="/admin/matched-jobs"><MatchedJobs /></UserRoute>} />
          <Route path="/saved-jobs" element={<UserRoute adminFallback="/admin"><SavedJobs /></UserRoute>} />
          <Route path="/applied-jobs" element={<UserRoute adminFallback="/admin"><AppliedJobs /></UserRoute>} />
          <Route path="/reminders" element={<UserRoute adminFallback="/admin"><Reminders /></UserRoute>} />
          <Route path="/add-job" element={<UserRoute adminFallback="/admin/add-job"><JobForm /></UserRoute>} />
          <Route path="/edit-job/:id" element={<UserRoute adminFallback="/admin"><JobForm /></UserRoute>} />
          <Route path="/profile" element={<UserRoute adminFallback="/admin/profile"><Profile /></UserRoute>} />
          <Route path="/analytics" element={<UserRoute adminFallback="/admin"><Analytics /></UserRoute>} />
          <Route path="/engine-applications" element={<UserRoute adminFallback="/admin"><EngineApplications /></UserRoute>} />
          <Route path="/tailor" element={<UserRoute adminFallback="/admin"><ResumeTailoring /></UserRoute>} />
          <Route path="/resumes" element={<UserRoute adminFallback="/admin"><ResumeVersions /></UserRoute>} />

          {/* Role-aware Shared Routes (Admin & User both supported with backend isolation) */}
          <Route path="/jobs/history" element={<ProtectedRoute><JobHistory /></ProtectedRoute>} />
          <Route path="/companies" element={<ProtectedRoute><Companies /></ProtectedRoute>} />
          <Route path="/sources" element={<ProtectedRoute><Sources /></ProtectedRoute>} />
          <Route path="/integrations" element={<ProtectedRoute><Integrations /></ProtectedRoute>} />

          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
  );
}

export default App;
