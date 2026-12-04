import { Navigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

// Guards User Panel routes so admins stay in the Admin Panel and never accidentally
// land on candidate resume, applied-jobs, or personal analytics views.
function UserRoute({ children, adminFallback = "/admin" }) {
  const { status, isAdmin } = useAuth();

  if (status === "loading") {
    return (
      <main className="grid min-h-screen place-items-center" aria-live="polite">
        Restoring your session…
      </main>
    );
  }
  if (status !== "authenticated") {
    return <Navigate to="/login" replace />;
  }
  if (isAdmin) {
    return <Navigate to={adminFallback} replace />;
  }

  return children;
}

export default UserRoute;
