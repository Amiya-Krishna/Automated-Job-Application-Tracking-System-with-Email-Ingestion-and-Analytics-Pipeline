import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const authState = {
  status: "authenticated",
  user: { id: 1, name: "Root Admin", email: "admin@test.co", role: "admin" },
  isAdmin: true,
  logout: vi.fn(),
  endSession: vi.fn(),
};

vi.mock("../context/AuthContext", () => ({
  useAuth: () => authState,
}));
vi.mock("../components/NotificationBell", () => ({ default: () => <div data-testid="notif-bell" /> }));
vi.mock("../components/ThemeToggle", () => ({ default: () => <div data-testid="theme-toggle" /> }));
vi.mock("../api", () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const { default: api } = await import("../api");
const { default: Navbar } = await import("../components/Navbar");
const { default: UserRoute } = await import("../components/UserRoute");
const { default: AdminMatchedJobs } = await import("../pages/AdminMatchedJobs");
const { default: AdminProfile } = await import("../pages/AdminProfile");
const { default: Admin } = await import("../pages/Admin");
const { default: SavedJobs } = await import("../pages/SavedJobs");
const { default: Reminders } = await import("../pages/Reminders");
const { default: MatchedJobs } = await import("../pages/MatchedJobs");
const { default: NotFound } = await import("../pages/NotFound");

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => cleanup());

describe("Role-separated panels and features (web)", () => {
  it("Admin Navbar omits Applied Jobs, Resumes, Tailor Resume, and Analytics links", () => {
    authState.isAdmin = true;
    authState.user = { id: 1, name: "Root Admin", email: "admin@test.co", role: "admin" };

    render(
      <MemoryRouter initialEntries={["/admin"]}>
        <Navbar />
      </MemoryRouter>,
    );

    expect(screen.getAllByText("Overview").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Matched Jobs").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Profile").length).toBeGreaterThan(0);
    expect(screen.queryByText("Applied Jobs")).toBeNull();
    expect(screen.queryByText("Resumes")).toBeNull();
    expect(screen.queryByText("Tailor Resume")).toBeNull();
    expect(screen.queryByText("Analytics")).toBeNull();
    expect(screen.queryByText("Saved Jobs")).toBeNull();
  });

  it("User Navbar exposes User Panel workflow links including Saved Jobs, Applied Jobs, Reminders, Resumes, Analytics", () => {
    authState.isAdmin = false;
    authState.user = { id: 10, name: "Alice", email: "alice@test.co", role: "user" };

    render(
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Navbar />
      </MemoryRouter>,
    );

    expect(screen.getAllByText("Overview").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Matched Jobs").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Saved Jobs").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Applied Jobs").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Reminders").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Resumes").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Analytics").length).toBeGreaterThan(0);
  });

  it("UserRoute blocks admins from User-only routes and redirects to /admin", () => {
    authState.isAdmin = true;
    authState.user = { id: 1, name: "Root Admin", email: "admin@test.co", role: "admin" };

    render(
      <MemoryRouter initialEntries={["/applied-jobs"]}>
        <Routes>
          <Route path="/admin" element={<p>Admin overview fallback</p>} />
          <Route path="/applied-jobs" element={<UserRoute><p>User Applied Jobs</p></UserRoute>} />
          <Route path="/admin/applied-jobs" element={<NotFound />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText("Admin overview fallback")).toBeTruthy();
    expect(screen.queryByText("User Applied Jobs")).toBeNull();
  });

  it("Admin Overview displays separated user vs admin counts and source breakdown", async () => {
    authState.isAdmin = true;
    authState.user = { id: 1, name: "Root Admin", email: "admin@test.co", role: "admin" };

    api.get.mockImplementation((url) => {
      if (url === "/admin/overview") {
        return Promise.resolve({
          data: {
            data: {
              users: 12,
              admins: 2,
              blockedUsers: 1,
              jobs: 45,
              adminCreatedJobs: 20,
              userCreatedJobs: 25,
              emailIngestedJobs: 9,
              extensionIngestedJobs: 7,
              manualCreatedJobs: 14,
              discoveryJobs: 15,
              recentUsers: [{ id: 11, name: "Jane", email: "jane@test.co", role: "user", status: "ACTIVE", createdAt: new Date().toISOString() }],
              recentJobs: [{ id: 50, title: "Platform Engineer", company: "Vercel", visibility: "GLOBAL", sourceType: "MANUAL", createdAt: new Date().toISOString() }],
              recentActivities: [{ id: 1, summary: "Admin published Platform Engineer", action: "admin_job_created", actorRole: "ADMIN", createdAt: new Date().toISOString() }],
              jobSourceDistribution: [{ source: "MANUAL", count: 14 }, { source: "EMAIL", count: 9 }],
              userRegistrationTrends: [{ date: "2026-12-04", count: 3 }],
              systemHealth: { database: "connected", queue: "standby", status: "healthy" },
            },
          },
        });
      }
      if (String(url).startsWith("/admin/users")) {
        return Promise.resolve({
          data: {
            data: [],
            meta: { total: 14, totalUsers: 12, totalAdmins: 2, page: 1, pageSize: 50 },
          },
        });
      }
      return Promise.resolve({ data: { data: [] } });
    });

    render(
      <MemoryRouter initialEntries={["/admin"]}>
        <Admin />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Admin Overview")).toBeTruthy();
    expect(await screen.findByText("12 users")).toBeTruthy();
    expect(await screen.findByText("2 admins")).toBeTruthy();
    expect(screen.getAllByText(/Platform Engineer/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Jane/).length).toBeGreaterThan(0);
  });

  it("Admin Matched Jobs strips Tailor Resume and Queue Apply candidate actions", async () => {
    authState.isAdmin = true;
    authState.user = { id: 1, name: "Root Admin", email: "admin@test.co", role: "admin" };

    api.get.mockResolvedValue({
      data: {
        data: [
          {
            id: 77,
            title: "Staff Backend Engineer",
            company: "Linear",
            location: "Remote",
            visibility: "GLOBAL",
            sourceType: "MANUAL",
            createdAt: new Date().toISOString(),
          },
        ],
        meta: { page: 1, pageSize: 12, total: 1 },
      },
    });

    render(
      <MemoryRouter initialEntries={["/admin/matched-jobs"]}>
        <AdminMatchedJobs />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Staff Backend Engineer")).toBeTruthy();
    expect(screen.queryByText(/Tailor Resume/i)).toBeNull();
    expect(screen.queryByText(/Queue apply/i)).toBeNull();
  });

  it("Admin Profile strictly excludes candidate resume/skills/experience fields", async () => {
    authState.isAdmin = true;
    authState.user = { id: 1, name: "Root Admin", email: "admin@test.co", role: "admin" };

    api.get.mockResolvedValue({
      data: {
        data: {
          id: 1,
          name: "Root Admin",
          email: "admin@test.co",
          role: "admin",
          status: "ACTIVE",
          createdAt: "2026-01-01T00:00:00.000Z",
          security: { activeSessions: 1, tokenVersion: 2 },
        },
      },
    });

    render(
      <MemoryRouter initialEntries={["/admin/profile"]}>
        <AdminProfile />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Account Details")).toBeTruthy();
    expect(screen.getByText("Change Password")).toBeTruthy();
    expect(screen.queryByText(/Master Resume/i)).toBeNull();
    expect(screen.queryByText(/Skills Extracted/i)).toBeNull();
    expect(screen.queryByText(/Years of experience/i)).toBeNull();
  });

  it("User Panel displays Global vs Personal distinction, SavedJobs bookmarks, and Reminders CRUD", async () => {
    authState.isAdmin = false;
    authState.user = { id: 2, name: "User A", email: "a@test.co", role: "user" };
    const user = userEvent.setup();

    api.get.mockImplementation((url) => {
      if (String(url).startsWith("/bookmarks")) {
        return Promise.resolve({
          data: {
            data: [
              {
                id: 101,
                jobId: 101,
                title: "Global Admin Role",
                companies: { name: "Acme" },
                visibility: "GLOBAL",
                source_type: "MANUAL",
                isBookmarked: true,
              },
              {
                id: 102,
                jobId: 102,
                title: "User Private Role",
                companies: { name: "Startup" },
                visibility: "PRIVATE",
                source_type: "EMAIL",
                isBookmarked: true,
              },
            ],
          },
        });
      }
      if (String(url).startsWith("/reminders")) {
        return Promise.resolve({
          data: {
            data: [
              {
                id: 11,
                title: "Email recruiter",
                type: "follow_up",
                dueAt: "2027-01-15T10:00:00.000Z",
                statusBucket: "upcoming",
              },
            ],
            meta: { upcoming: 1, overdue: 0, completed: 0 },
          },
        });
      }
      if (String(url).startsWith("/jobs")) {
        return Promise.resolve({ data: [] });
      }
      if (String(url).startsWith("/filters")) {
        return Promise.resolve({ data: { data: [] } });
      }
      if (String(url).startsWith("/engine/jobs")) {
        return Promise.resolve({
          data: {
            data: [
              {
                id: 101,
                title: "Global Admin Role",
                companies: { name: "Acme" },
                visibility: "GLOBAL",
                source_type: "MANUAL",
                isBookmarked: false,
              },
            ],
            meta: { page: 1, pageSize: 12, total: 1, hasProfile: true },
          },
        });
      }
      return Promise.resolve({ data: { data: [] } });
    });
    api.delete.mockResolvedValue({ data: { message: "Removed" } });
    api.post.mockResolvedValue({ data: { data: { id: 12 } } });

    render(
      <MemoryRouter initialEntries={["/saved-jobs"]}>
        <SavedJobs />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Global Admin Role")).toBeTruthy();
    expect(screen.getByText("User Private Role")).toBeTruthy();
    expect(screen.getByText("Global Job")).toBeTruthy();
    expect(screen.getByText("Personal Job")).toBeTruthy();

    const removeButtons = screen.getAllByRole("button", { name: /Remove bookmark/i });
    await user.click(removeButtons[0]);
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith("/bookmarks/101"));

    cleanup();

    render(
      <MemoryRouter initialEntries={["/reminders"]}>
        <Reminders />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Email recruiter")).toBeTruthy();
    expect(screen.getByText(/Upcoming \(1\)/)).toBeTruthy();

    cleanup();

    render(
      <MemoryRouter initialEntries={["/matched-jobs"]}>
        <MatchedJobs />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Global Admin Role")).toBeTruthy();
    expect(screen.getByLabelText("Filter by visibility scope")).toBeTruthy();
    expect(screen.getByLabelText("Filter by job source")).toBeTruthy();
    expect(screen.getByLabelText("Filter by workplace arrangement")).toBeTruthy();
    expect(screen.getByLabelText("Filter by experience level")).toBeTruthy();
  });
});
