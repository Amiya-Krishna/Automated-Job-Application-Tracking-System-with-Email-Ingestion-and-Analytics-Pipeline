import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const authState = {
  status: "authenticated",
  user: { id: 2, name: "Alice Candidate", email: "alice@test.dev", role: "user" },
  isAdmin: false,
  features: {
    userDashboard: true,
    matchedJobs: true,
    bookmarks: true,
    applications: true,
    resumes: true,
    resumeTailoring: true,
    candidateProfile: true,
    personalAnalytics: true,
    adminOverview: false,
    adminUsers: false,
    adminJobs: false,
    adminDiscovery: false,
    adminProfile: false,
  },
  logout: vi.fn(),
  can: () => true,
};

vi.mock("../context/AuthContext", () => ({
  useAuth: () => authState,
}));

vi.mock("../context/NotificationContext", () => ({
  useNotifications: () => ({
    notifications: [],
    unreadCount: 0,
    loading: false,
    refresh: vi.fn(),
    markRead: vi.fn(),
    markAllRead: vi.fn(),
    remove: vi.fn(),
  }),
}));

vi.mock("../api", () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    patch: vi.fn(),
  },
}));

vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    ResponsiveContainer: ({ children, minWidth = 0 }) => (
      <div data-testid="recharts-responsive-container" data-min-width={minWidth} style={{ width: "100%", height: 240 }}>
        {typeof children === "function" ? children({ width: 320, height: 240 }) : children}
      </div>
    ),
  };
});

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = ResizeObserverStub;
if (!window.matchMedia) {
  window.matchMedia = () => ({
    matches: false,
    media: "",
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  });
}

const { default: api } = await import("../api");
const { default: toast } = await import("react-hot-toast");
const { ThemeProvider } = await import("../context/ThemeContext");
const { default: Navbar } = await import("../components/Navbar");
const { default: Analytics } = await import("../pages/Analytics");
const { default: AdminMatchedJobs } = await import("../pages/AdminMatchedJobs");
const { default: Admin } = await import("../pages/Admin");
const { default: JobCard } = await import("../components/JobCard");
const { default: JobHistory } = await import("../pages/JobHistory");
const { default: SavedJobs } = await import("../pages/SavedJobs");

const renderWithProviders = (ui, initialEntries = ["/"]) =>
  render(
    <ThemeProvider>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </ThemeProvider>,
  );

function setRole(role) {
  const isAdmin = role === "admin";
  authState.isAdmin = isAdmin;
  authState.user = isAdmin
    ? { id: 1, name: "Root Admin", email: "admin@test.dev", role: "admin" }
    : { id: 2, name: "Alice Candidate", email: "alice@test.dev", role: "user" };
}

function buildHistoryPayload({ isAdmin = false, jobs, grouped, facetsYears, deletedJobsCount = 1 }) {
  return {
    data: jobs,
    grouped,
    facets: {
      years: facetsYears,
      owners: isAdmin
        ? [
            { id: 1, name: "Root Admin", email: "admin@test.dev", role: "admin" },
            { id: 2, name: "Alice Candidate", email: "alice@test.dev", role: "user" },
          ]
        : [],
    },
    stats: {
      totalActiveJobs: jobs.length,
      totalGlobalJobs: jobs.filter((j) => j.visibility === "GLOBAL").length,
      totalPrivateJobs: jobs.filter((j) => j.visibility === "PRIVATE").length,
      jobsThisMonth: 2,
      jobsThisYear: 2,
      deletedJobsCount: isAdmin ? deletedJobsCount : null,
    },
    meta: {
      page: 1,
      pageSize: 25,
      total: jobs.length,
      totalPages: 1,
      sort: "newest",
      isAdmin,
      onlyDeleted: false,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  setRole("user");
});

afterEach(() => {
  cleanup();
});

describe("Phase 2: Mobile Navigation & Responsive Analytics (320px to 1440px)", () => {
  it("opens Analytics and Job History links from mobile Navbar drawer for normal users", async () => {
    setRole("user");
    const user = userEvent.setup();
    const { container } = renderWithProviders(<Navbar />, ["/"]);

    const toggle = container.querySelector('button[aria-expanded]');
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const analyticsLinks = screen.getAllByRole("link", { name: /Analytics/i });
    const historyLinks = screen.getAllByRole("link", { name: /Job History/i });
    expect(analyticsLinks.some((a) => a.getAttribute("href") === "/analytics")).toBe(true);
    expect(historyLinks.some((a) => a.getAttribute("href") === "/jobs/history")).toBe(true);
  });

  it("renders Analytics charts, KPI cards, and Retry cleanly across 320px through 1440px viewports", async () => {
    setRole("user");
    let failOnce = true;
    api.get.mockImplementation(async (url) => {
      if (url.startsWith("/analytics/funnel")) {
        return { data: { data: { matched: 12, applied: 6, interview: 3, offer: 1 } } };
      }
      if (url.startsWith("/analytics")) {
        if (failOnce) {
          failOnce = false;
          throw new Error("Network temporarily unavailable");
        }
        return {
          data: {
            data: {
              totalApplications: 6,
              responseRatePct: 66.7,
              averageResponseTimeHours: null,
              conversionRate: {
                appliedToInterviewPct: 50,
                interviewToOfferPct: 33.3,
                appliedToOfferPct: 16.7,
              },
              counts: { responses: 4, interviews: 3, offers: 1 },
            },
          },
        };
      }
      return { data: {} };
    });

    const user = userEvent.setup();
    const { container } = renderWithProviders(<Analytics />, ["/analytics"]);

    const retryBtn = await screen.findByRole("button", { name: /Try again|Retry/i });
    await user.click(retryBtn);

    await screen.findByText("66.7%");
    expect(screen.getByRole("heading", { name: /Outcome Breakdown/i })).toBeTruthy();
    expect(screen.getAllByText(/funnel/i).length).toBeGreaterThanOrEqual(1);

    const widths = [320, 360, 375, 390, 414, 425, 768, 1024, 1440];
    for (const w of widths) {
      window.innerWidth = w;
      fireEvent(window, new Event("resize"));
      await waitFor(() => {
        expect(screen.getAllByTestId("recharts-responsive-container").length).toBeGreaterThanOrEqual(2);
      });
      const main = container.querySelector("main");
      expect(main?.className).toContain("min-w-0");
      expect(main?.parentElement?.className).toContain("overflow-x-hidden");
    }
  });
});

describe("Phase 3: Admin Job Cards omit Global/Private badge while User cards keep them", () => {
  it("hides Global/Private pill labels on AdminMatchedJobs & Admin Overview cards", async () => {
    setRole("admin");
    api.get.mockImplementation(async (url) => {
      if (url.startsWith("/admin/jobs")) {
        return {
          data: {
            data: [
              {
                id: 501,
                title: "Staff Platform Engineer",
                company: "Globex",
                location: "Remote",
                visibility: "GLOBAL",
                createdByRole: "ADMIN",
                sourceType: "DISCOVERY",
              },
            ],
            meta: { total: 1, page: 1, pageSize: 24 },
          },
        };
      }
      if (url === "/admin/overview") {
        return {
          data: {
            data: {
              users: 4,
              admins: 1,
              totalJobs: 8,
              companies: 3,
              sources: 4,
              discoveryRuns: 2,
              recentUsers: [],
              recentJobs: [
                {
                  id: 501,
                  title: "Staff Platform Engineer",
                  company: "Globex",
                  visibility: "GLOBAL",
                  createdAt: "2026-12-01T00:00:00Z",
                },
              ],
              recentActivities: [],
              jobSourceDistribution: [{ source: "DISCOVERY", label: "Discovery", count: 8 }],
            },
          },
        };
      }
      if (url === "/admin/activities") return { data: { data: [] } };
      return { data: { data: [] } };
    });

    const { unmount } = renderWithProviders(<AdminMatchedJobs />);
    await screen.findByText("Staff Platform Engineer");
    expect(screen.queryByText(/^Global$/i)).toBeNull();
    expect(screen.queryByText(/^Private$/i)).toBeNull();
    expect(screen.queryByText(/^Personal$/i)).toBeNull();
    unmount();

    renderWithProviders(<Admin />);
    await screen.findByText("Staff Platform Engineer");
    expect(screen.queryByText(/^GLOBAL$/i)).toBeNull();
    expect(screen.queryByText(/^PRIVATE$/i)).toBeNull();
  });

  it("preserves Global Job / Personal Job badge on User JobCard", () => {
    setRole("user");
    renderWithProviders(
      <JobCard
        job={{
          id: 77,
          title: "Cloud Engineer",
          company: "Stripe",
          location: "Remote",
          visibility: "PRIVATE",
          isOwner: true,
          status: "new",
          sourceType: "MANUAL",
          matchScore: 84,
        }}
        onTrack={() => {}}
      />,
    );
    expect(screen.getByText(/Personal/i)).toBeTruthy();
  });

  it("displays Email label on JobCard when source platform is gmail", () => {
    setRole("user");
    renderWithProviders(
      <JobCard
        job={{
          id: 78,
          title: "Backend Intern",
          company: "Linear",
          location: "Remote",
          visibility: "PRIVATE",
          isOwner: true,
          status: "new",
          platform: "gmail",
          matchScore: 80,
        }}
        onTrack={() => {}}
      />,
    );
    expect(screen.getByText("Email")).toBeTruthy();
  });
});

describe("Phases 4, 5, 6, 8 & 9: Job History Chronology, Filters, RBAC Delete & Recovery", () => {
  const userJobs = [
    {
      id: 101,
      title: "Platform SRE",
      company: "Cloudflare",
      visibility: "GLOBAL",
      createdByRole: "ADMIN",
      sourceType: "DISCOVERY",
      createdAt: "2026-12-03T10:00:00Z",
      isOwner: false,
      ownerLabel: "Admin / System",
      canDelete: false,
      canRestore: false,
    },
    {
      id: 102,
      title: "Backend Dev",
      company: "Stripe",
      visibility: "PRIVATE",
      createdByRole: "USER",
      sourceType: "MANUAL",
      createdAt: "2026-12-02T10:00:00Z",
      isOwner: true,
      ownerLabel: "You",
      canDelete: true,
      canRestore: false,
    },
    {
      id: 103,
      title: "API Architect",
      company: "Google",
      visibility: "PRIVATE",
      createdByRole: "USER",
      sourceType: "EMAIL",
      createdAt: "2026-11-18T10:00:00Z",
      isOwner: true,
      ownerLabel: "You",
      canDelete: true,
      canRestore: false,
    },
    {
      id: 104,
      title: "Legacy Systems Dev",
      company: "Oracle",
      visibility: "GLOBAL",
      createdByRole: "ADMIN",
      sourceType: "DISCOVERY",
      createdAt: "2025-03-14T10:00:00Z",
      isOwner: false,
      ownerLabel: "Admin / System",
      canDelete: false,
      canRestore: false,
    },
  ];

  const groupedUser = [
    {
      year: 2026,
      totalCount: 3,
      months: [
        { month: 12, monthName: "December", totalCount: 2, jobs: [userJobs[0], userJobs[1]] },
        { month: 11, monthName: "November", totalCount: 1, jobs: [userJobs[2]] },
      ],
    },
    {
      year: 2025,
      totalCount: 1,
      months: [{ month: 3, monthName: "March", totalCount: 1, jobs: [] }],
    },
  ];

  const facetsUser = [
    {
      year: 2026,
      count: 3,
      months: [
        { month: 12, monthName: "December", count: 2 },
        { month: 11, monthName: "November", count: 1 },
      ],
    },
    {
      year: 2025,
      count: 1,
      months: [{ month: 3, monthName: "March", count: 1 }],
    },
  ];

  it("displays newest year/month first with counts, collapsible tree, incremental load, and filters", async () => {
    setRole("user");
    api.get.mockImplementation(async (url) => {
      if (url.includes("year=2025") && url.includes("month=3")) {
        return {
          data: buildHistoryPayload({
            isAdmin: false,
            jobs: [userJobs[3]],
            grouped: [
              {
                year: 2025,
                totalCount: 1,
                months: [{ month: 3, monthName: "March", totalCount: 1, jobs: [userJobs[3]] }],
              },
            ],
            facetsYears: facetsUser,
          }),
        };
      }
      return {
        data: buildHistoryPayload({
          isAdmin: false,
          jobs: userJobs.slice(0, 3),
          grouped: groupedUser,
          facetsYears: facetsUser,
        }),
      };
    });

    const user = userEvent.setup();
    const { container } = renderWithProviders(<JobHistory />);

    await screen.findByText("Platform SRE");
    // Regular user does NOT see Admin archive/audit tabs
    expect(screen.queryByRole("tab", { name: /Deletion Audit Log/i })).toBeNull();

    // Newest year first, collapsible 2025 year & March incremental load
    const expandedBtns = [...container.querySelectorAll('button[aria-expanded]')];
    const y2026Btn = expandedBtns.find((b) => b.textContent.includes("2026"));
    const y2025Btn = expandedBtns.find((b) => b.textContent.includes("2025"));
    expect(y2026Btn).toBeTruthy();
    expect(y2025Btn).toBeTruthy();
    expect(y2026Btn.compareDocumentPosition(y2025Btn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(y2025Btn);
    const marchBtn = [...container.querySelectorAll('button[aria-expanded]')].find((b) =>
      b.textContent.includes("March"),
    );
    expect(marchBtn).toBeTruthy();
    await user.click(marchBtn);
    await screen.findByText("Legacy Systems Dev");

    // Filters issue clean backend query params
    await user.type(screen.getByLabelText("Search jobs by company or title"), "Stripe");
    await waitFor(() => {
      expect(api.get.mock.calls.some(([u]) => u.includes("search=Stripe"))).toBe(true);
    });

    await user.selectOptions(screen.getByLabelText("Filter by year"), "2026");
    await user.selectOptions(screen.getByLabelText("Filter by job visibility"), "PRIVATE");
    await user.selectOptions(screen.getByLabelText("Sort job history"), "oldest");
    await waitFor(() => {
      expect(
        api.get.mock.calls.some(
          ([u]) => u.includes("year=2026") && u.includes("visibility=PRIVATE") && u.includes("sort=oldest"),
        ),
      ).toBe(true);
    });
  });

  it("enforces user delete permissions (hides on Admin Global, confirms & deletes own) and supports Admin recovery + audit logs", async () => {
    setRole("user");
    let activeJobs = userJobs.slice(0, 3);
    api.get.mockImplementation(async () => ({
      data: buildHistoryPayload({
        isAdmin: false,
        jobs: activeJobs,
        grouped: [
          {
            year: 2026,
            totalCount: activeJobs.length,
            months: [
              {
                month: 12,
                monthName: "December",
                totalCount: activeJobs.filter((j) => j.createdAt.startsWith("2026-12")).length,
                jobs: activeJobs.filter((j) => j.createdAt.startsWith("2026-12")),
              },
              {
                month: 11,
                monthName: "November",
                totalCount: activeJobs.filter((j) => j.createdAt.startsWith("2026-11")).length,
                jobs: activeJobs.filter((j) => j.createdAt.startsWith("2026-11")),
              },
            ].filter((m) => m.jobs.length > 0),
          },
        ],
        facetsYears: facetsUser.slice(0, 1),
      }),
    }));
    api.delete.mockImplementation(async (url) => {
      const delId = Number(url.split("/").pop());
      activeJobs = activeJobs.filter((j) => j.id !== delId);
      return { data: { message: "Job deleted", data: { id: delId, softDeleted: true } } };
    });

    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<JobHistory />);

    await screen.findByText("Backend Dev");
    // No delete button on Admin Global job (canDelete: false)
    expect(screen.queryByRole("button", { name: "Delete Platform SRE at Cloudflare" })).toBeNull();

    // User deletes own private job via ConfirmDialog
    await user.click(screen.getByRole("button", { name: "Delete Backend Dev at Stripe" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Are you sure you want to delete this job?")).toBeTruthy();
    expect(within(dialog).getByText("Backend Dev")).toBeTruthy();
    expect(within(dialog).getByText("Stripe")).toBeTruthy();
    expect(within(dialog).getByText(/will no longer appear in active job listings/i)).toBeTruthy();

    await user.type(within(dialog).getByLabelText("Reason (optional)"), "Applied elsewhere");

    // Verify API 403/failure keeps job intact and displays error inside ConfirmDialog before succeeding
    api.delete.mockRejectedValueOnce({ response: { data: { message: "Forbidden by policy" } } });
    await user.click(within(dialog).getByRole("button", { name: "Delete job" }));
    await within(dialog).findByText("Forbidden by policy");
    expect(screen.getAllByText("Backend Dev").length).toBeGreaterThanOrEqual(2);

    await user.click(within(dialog).getByRole("button", { name: "Delete job" }));

    await waitFor(() => {
      expect(api.delete).toHaveBeenCalledWith("/jobs/history/102", { data: { reason: "Applied elsewhere" } });
    });
    expect(toast.success).toHaveBeenCalledWith('Deleted "Backend Dev"');
    expect(screen.queryByText("Backend Dev")).toBeNull();
    unmount();

    // Admin view: bulk delete, restore deleted job, and view Deletion Audit Log
    setRole("admin");
    const adminJobs = userJobs.slice(0, 2).map((j) => ({ ...j, canDelete: true }));
    const deletedJob = {
      id: 109,
      title: "Archived Principal Dev",
      company: "Netflix",
      visibility: "GLOBAL",
      createdByRole: "ADMIN",
      sourceType: "DISCOVERY",
      createdAt: "2026-10-01T10:00:00Z",
      deletedAt: "2026-12-05T09:00:00Z",
      deletionReason: "Expired",
      isOwner: true,
      ownerLabel: "Admin / System",
      canDelete: false,
      canRestore: true,
    };

    api.get.mockImplementation(async (url) => {
      if (url.startsWith("/admin/audit-logs/deletions")) {
        return {
          data: {
            data: [
              {
                id: 99,
                jobId: 109,
                deletedByUserId: 1,
                deletedByRole: "ADMIN",
                actor: { id: 1, name: "Root Admin", email: "admin@test.dev", role: "admin" },
                deletionType: "SOFT_DELETE",
                jobVisibility: "GLOBAL",
                jobTitle: "Archived Principal Dev",
                companyName: "Netflix",
                reason: "Expired",
                deletedAt: "2026-12-05T09:00:00Z",
              },
            ],
            meta: { page: 1, pageSize: 25, total: 1, totalPages: 1 },
          },
        };
      }
      if (url.includes("onlyDeleted=true")) {
        return {
          data: {
            ...buildHistoryPayload({
              isAdmin: true,
              jobs: [deletedJob],
              grouped: [{ year: 2026, totalCount: 1, months: [{ month: 10, monthName: "October", totalCount: 1, jobs: [deletedJob] }] }],
              facetsYears: [{ year: 2026, count: 1, months: [{ month: 10, monthName: "October", count: 1 }] }],
            }),
            meta: { page: 1, pageSize: 25, total: 1, totalPages: 1, sort: "newest", isAdmin: true, onlyDeleted: true },
          },
        };
      }
      return {
        data: buildHistoryPayload({
          isAdmin: true,
          jobs: adminJobs,
          grouped: [{ year: 2026, totalCount: 2, months: [{ month: 12, monthName: "December", totalCount: 2, jobs: adminJobs }] }],
          facetsYears: [{ year: 2026, count: 2, months: [{ month: 12, monthName: "December", count: 2 }] }],
        }),
      };
    });
    api.post.mockResolvedValue({ data: { message: "OK", deleted: [{ id: 101 }, { id: 102 }], failed: [] } });

    renderWithProviders(<JobHistory />);

    await screen.findByText("Platform SRE");
    await user.click(screen.getByRole("button", { name: "Select deletable" }));
    await user.click(screen.getByRole("button", { name: /Delete Selected \(2\)/i }));
    const bulkDialog = await screen.findByRole("dialog");
    await user.click(within(bulkDialog).getByRole("button", { name: /Delete 2 jobs/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/jobs/history/bulk-delete", { ids: [101, 102], reason: undefined });
    });

    await user.click(screen.getByRole("tab", { name: /Deleted \/ Recovery/i }));
    const octBtn = await screen.findByRole("button", { name: /October/i });
    if (octBtn.getAttribute("aria-expanded") !== "true") {
      await user.click(octBtn);
    }
    await screen.findByText("Archived Principal Dev");
    await user.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/jobs/history/109/restore");
    });

    await user.click(screen.getByRole("tab", { name: "Deletion Audit Log" }));
    await screen.findByText(/Archived Principal Dev/);
    expect(screen.getByText(/SOFT_DELETE/)).toBeTruthy();
    expect(screen.getByText(/Reason: Expired/)).toBeTruthy();
  });

  it("supports Permanent Delete beside Restore in BOTH Admin Panel and User Panel Deleted Jobs with confirmation, loading, error handling, and empty state", async () => {
    // 1. User Panel Deleted Jobs: Restore & Permanent Delete
    setRole("user");
    let userDeleted = [
      {
        id: 201,
        title: "My Deleted Backend Role",
        company: "Stripe",
        visibility: "PRIVATE",
        createdByRole: "USER",
        sourceType: "MANUAL",
        createdAt: "2026-11-20T10:00:00Z",
        deletedAt: "2026-12-01T10:00:00Z",
        permanentDeleteAt: "2026-12-31T10:00:00Z",
        deletionReason: "Applied elsewhere",
        isOwner: true,
        ownerLabel: "You",
        canDelete: false,
        canRestore: true,
        canPermanentDelete: true,
      },
      {
        id: 202,
        title: "My Second Deleted Role",
        company: "Linear",
        visibility: "PRIVATE",
        createdByRole: "USER",
        sourceType: "EMAIL",
        createdAt: "2026-11-10T10:00:00Z",
        deletedAt: "2026-12-02T10:00:00Z",
        permanentDeleteAt: "2027-01-01T10:00:00Z",
        isOwner: true,
        ownerLabel: "You",
        canDelete: false,
        canRestore: true,
        canPermanentDelete: true,
      },
    ];

    api.get.mockImplementation(async (url) => {
      if (url.includes("onlyDeleted=true")) {
        return {
          data: {
            ...buildHistoryPayload({
              isAdmin: false,
              jobs: userDeleted,
              grouped: userDeleted.length
                ? [{ year: 2026, totalCount: userDeleted.length, months: [{ month: 11, monthName: "November", totalCount: userDeleted.length, jobs: userDeleted }] }]
                : [],
              facetsYears: userDeleted.length
                ? [{ year: 2026, count: userDeleted.length, months: [{ month: 11, monthName: "November", count: userDeleted.length }] }]
                : [],
              deletedJobsCount: userDeleted.length,
            }),
            stats: {
              totalActiveJobs: 1,
              totalGlobalJobs: 1,
              totalPrivateJobs: 0,
              jobsThisMonth: 1,
              jobsThisYear: 1,
              deletedJobsCount: userDeleted.length,
            },
            meta: { page: 1, pageSize: 25, total: userDeleted.length, totalPages: 1, sort: "newest", isAdmin: false, onlyDeleted: true },
          },
        };
      }
      return {
        data: {
          ...buildHistoryPayload({
            isAdmin: false,
            jobs: [userJobs[0]],
            grouped: [{ year: 2026, totalCount: 1, months: [{ month: 12, monthName: "December", totalCount: 1, jobs: [userJobs[0]] }] }],
            facetsYears: [{ year: 2026, count: 1, months: [{ month: 12, monthName: "December", count: 1 }] }],
            deletedJobsCount: userDeleted.length,
          }),
          stats: {
            totalActiveJobs: 1,
            totalGlobalJobs: 1,
            totalPrivateJobs: 0,
            jobsThisMonth: 1,
            jobsThisYear: 1,
            deletedJobsCount: userDeleted.length,
          },
        },
      };
    });

    api.post.mockImplementation(async (url) => {
      if (url.endsWith("/restore")) {
        const id = Number(url.split("/")[3]);
        userDeleted = userDeleted.filter((j) => j.id !== id);
        return { data: { message: "Job restored", data: { id, restored: true } } };
      }
      return { data: {} };
    });

    api.delete.mockImplementation(async (url) => {
      if (url.endsWith("/permanent")) {
        const id = Number(url.split("/")[3]);
        userDeleted = userDeleted.filter((j) => j.id !== id);
        return { data: { message: "Job permanently deleted", data: { id, permanentlyDeleted: true } } };
      }
      return { data: {} };
    });

    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<JobHistory />);

    // User sees Deleted / Recovery tab (not Deletion Audit Log)
    const deletedTab = await screen.findByRole("tab", { name: /Deleted \/ Recovery/i });
    expect(screen.queryByRole("tab", { name: /Deletion Audit Log/i })).toBeNull();
    await user.click(deletedTab);

    await screen.findByText("My Deleted Backend Role");
    expect(screen.getAllByRole("button", { name: "Restore" }).length).toBe(2);
    expect(screen.getAllByRole("button", { name: "Permanent Delete" }).length).toBe(2);

    // User restores first deleted job
    await user.click(screen.getAllByRole("button", { name: "Restore" })[0]);
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/jobs/history/201/restore");
    });
    expect(toast.success).toHaveBeenCalledWith('Restored "My Deleted Backend Role"');
    await waitFor(() => {
      expect(screen.queryByText("My Deleted Backend Role")).toBeNull();
    });

    // User opens Permanent Delete confirmation dialog for second job, cancels first (no delete call)
    await user.click(screen.getByRole("button", { name: "Permanent Delete" }));
    const cancelPermDialog = await screen.findByRole("dialog");
    expect(
      within(cancelPermDialog).getByText("Are you sure you want to permanently delete this job? This action cannot be undone."),
    ).toBeTruthy();
    await user.click(within(cancelPermDialog).getByRole("button", { name: "Cancel" }));
    expect(api.delete).not.toHaveBeenCalled();

    // Re-open Permanent Delete confirmation dialog
    await user.click(screen.getByRole("button", { name: "Permanent Delete" }));
    const permDialog = await screen.findByRole("dialog");
    expect(
      within(permDialog).getByText("Are you sure you want to permanently delete this job? This action cannot be undone."),
    ).toBeTruthy();

    // Error handling keeps card intact and surfaces inline error
    api.delete.mockRejectedValueOnce({ response: { data: { message: "Forbidden permanent delete" } } });
    await user.click(within(permDialog).getByRole("button", { name: "Permanent Delete" }));
    await within(permDialog).findByText("Forbidden permanent delete");
    expect(screen.getAllByText("My Second Deleted Role").length).toBeGreaterThanOrEqual(2);

    // Confirming succeeds, removes card, and shows empty state
    await user.click(within(permDialog).getByRole("button", { name: "Permanent Delete" }));
    await waitFor(() => {
      expect(api.delete).toHaveBeenCalledWith("/jobs/history/202/permanent");
    });
    expect(toast.success).toHaveBeenCalledWith('Permanently deleted "My Second Deleted Role"');
    await screen.findByText("No deleted jobs in archive");
    unmount();

    // 2. Admin Panel Deleted Jobs: Permanent Delete beside Restore across mobile & desktop widths
    setRole("admin");
    let adminDeleted = [
      {
        id: 301,
        title: "Admin Global Archived Role",
        company: "Vercel",
        visibility: "GLOBAL",
        createdByRole: "ADMIN",
        sourceType: "DISCOVERY",
        createdAt: "2026-10-05T10:00:00Z",
        deletedAt: "2026-12-03T10:00:00Z",
        permanentDeleteAt: "2027-01-02T10:00:00Z",
        isOwner: true,
        ownerLabel: "Admin / System",
        canDelete: false,
        canRestore: true,
        canPermanentDelete: true,
      },
    ];
    api.get.mockImplementation(async (url) => {
      if (url.includes("onlyDeleted=true")) {
        return {
          data: {
            ...buildHistoryPayload({
              isAdmin: true,
              jobs: adminDeleted,
              grouped: adminDeleted.length
                ? [{ year: 2026, totalCount: 1, months: [{ month: 10, monthName: "October", totalCount: 1, jobs: adminDeleted }] }]
                : [],
              facetsYears: adminDeleted.length
                ? [{ year: 2026, count: 1, months: [{ month: 10, monthName: "October", count: 1 }] }]
                : [],
              deletedJobsCount: adminDeleted.length,
            }),
            meta: { page: 1, pageSize: 25, total: adminDeleted.length, totalPages: 1, sort: "newest", isAdmin: true, onlyDeleted: true },
          },
        };
      }
      return {
        data: buildHistoryPayload({
          isAdmin: true,
          jobs: [],
          grouped: [],
          facetsYears: [],
          deletedJobsCount: adminDeleted.length,
        }),
      };
    });
    api.delete.mockImplementation(async (url) => {
      if (url.endsWith("/permanent")) {
        const id = Number(url.split("/")[3]);
        adminDeleted = adminDeleted.filter((j) => j.id !== id);
        return { data: { message: "Job permanently deleted", data: { id, permanentlyDeleted: true } } };
      }
      return { data: {} };
    });

    renderWithProviders(<JobHistory />);
    await user.click(await screen.findByRole("tab", { name: /Deleted \/ Recovery/i }));
    await screen.findByText("Admin Global Archived Role");

    const restoreBtn = screen.getByRole("button", { name: "Restore" });
    const permBtn = screen.getByRole("button", { name: "Permanent Delete" });
    expect(restoreBtn.parentElement).toBe(permBtn.parentElement);

    await user.click(permBtn);
    const adminPermDialog = await screen.findByRole("dialog");
    await user.click(within(adminPermDialog).getByRole("button", { name: "Permanent Delete" }));
    await waitFor(() => {
      expect(api.delete).toHaveBeenCalledWith("/jobs/history/301/permanent");
    });
    await screen.findByText("No deleted jobs in archive");
  });

  it("renders SavedJobs with canonical Tailwind v4 layout utilities across viewports and avoids legacy non-canonical classes", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    setRole("user");
    api.get.mockImplementation(async (url) => {
      if (url === "/bookmarks") {
        return {
          data: {
            data: [
              {
                id: 88,
                title: "Principal Frontend Engineer",
                company: "Linear",
                visibility: "GLOBAL",
                status: "new",
                sourceType: "DISCOVERY",
              },
            ],
          },
        };
      }
      return { data: { data: [] } };
    });

    const { container } = renderWithProviders(<SavedJobs />);
    await screen.findByText("Principal Frontend Engineer");
    const searchInput = screen.getByPlaceholderText(/Filter saved jobs/i);
    expect(searchInput.className).toContain("min-w-55");

    for (const w of [320, 375, 425, 768, 1024, 1440]) {
      window.innerWidth = w;
      fireEvent(window, new Event("resize"));
      expect(container.querySelector("main")?.className).toContain("min-w-0");
    }

    const legacyTokens = [
      "min-h-[40px]",
      "min-h-[42px]",
      "min-h-[44px]",
      "min-h-[34px]",
      "min-w-[200px]",
      "min-w-[220px]",
      "rounded-[24px]",
      "break-words",
    ];
    for (const rel of [
      "src/components/Navbar.jsx",
      "src/pages/AdminMatchedJobs.jsx",
      "src/pages/Analytics.jsx",
      "src/pages/JobHistory.jsx",
      "src/pages/SavedJobs.jsx",
    ]) {
      const code = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      for (const tok of legacyTokens) {
        expect(code.includes(tok), `${rel} should not contain ${tok}`).toBe(false);
      }
    }
  });

  it("Task 1 & 2: User Job History cards omit internal provenance, render clean job fields safely, and JobDetailModal separates skills from perks/docs", async () => {
    setRole("user");
    const cleanUserJobs = [
      {
        id: 501,
        title: "Software Engineer Intern",
        company: "Razorpay",
        location: "Bengaluru",
        workArrangement: "Hybrid",
        employmentType: "Internship",
        compensation: "₹25,000/month",
        skills: ["JavaScript", "React", "Node.js", "TypeScript"],
        applicationDeadline: "2026-12-20T00:00:00Z",
        visibility: "GLOBAL",
        createdByRole: null,
        sourceType: null,
        ownerLabel: null,
        createdAt: "2026-12-06T10:00:00Z",
        canDelete: false,
        canRestore: false,
      },
      {
        id: 502,
        title: "Backend Intern",
        company: "Wispr Flow",
        location: null,
        workArrangement: null,
        employmentType: null,
        compensation: null,
        skills: [],
        applicationDeadline: null,
        visibility: "PRIVATE",
        createdByRole: null,
        sourceType: null,
        ownerLabel: null,
        createdAt: "2026-12-05T10:00:00Z",
        canDelete: true,
        canRestore: false,
      },
    ];

    api.get.mockImplementation(async (url) => {
      if (url === "/engine/jobs/501") {
        return {
          data: {
            data: {
              id: 501,
              title: "Software Engineer Intern",
              companies: { name: "Razorpay" },
              visibility: "GLOBAL",
              skills: ["JavaScript", "React"],
              structuredDetails: {
                overview: "Work with the Checkout team.",
                requiredSkills: ["JavaScript", "React"],
                qualificationsAndEligibility: ["B.Tech in Computer Science"],
                responsibilities: ["Build accessible React components"],
                requiredDocuments: ["Resume required"],
                benefitsAndPerks: ["Certificate provided", "Letter of recommendation provided"],
                workArrangement: "Hybrid",
                compensation: "₹25,000/month",
                jobDetails: { employmentType: "Internship", openings: "3" },
                additionalInformation: [],
              },
              notes: [],
              reminders: [],
            },
          },
        };
      }
      return {
        data: buildHistoryPayload({
          isAdmin: false,
          jobs: cleanUserJobs,
          grouped: [
            {
              year: 2026,
              totalCount: 2,
              months: [{ month: 12, monthName: "December", totalCount: 2, jobs: cleanUserJobs }],
            },
          ],
          facetsYears: [{ year: 2026, count: 2, months: [{ month: 12, monthName: "December", count: 2 }] }],
        }),
      };
    });

    const user = userEvent.setup();
    renderWithProviders(<JobHistory />);

    await screen.findByText("Software Engineer Intern");
    expect(screen.getByText("Razorpay")).toBeTruthy();
    expect(screen.getByText("Bengaluru · Hybrid · Internship")).toBeTruthy();
    expect(screen.getByText("₹25,000/month")).toBeTruthy();
    expect(screen.getByText(/JavaScript · React · Node\.js/)).toBeTruthy();
    expect(screen.getByText(/Application deadline: 20 December 2026/i)).toBeTruthy();

    // Missing fields are cleanly omitted without fake labels, null, undefined, or internal metadata
    expect(screen.queryByText(/Admin \/ System/i)).toBeNull();
    expect(screen.queryByText(/Source\/Owner/i)).toBeNull();
    expect(screen.queryByText(/DISCOVERY/)).toBeNull();
    expect(screen.queryByText("Global")).toBeNull();
    expect(screen.queryByText(/Internal record/i)).toBeNull();
    expect(screen.queryByText(/\bnull\b|\bundefined\b/i)).toBeNull();

    // Open details modal and verify Task 2 separated sections
    await user.click(screen.getByRole("button", { name: "Software Engineer Intern" }));
    const dialog = await screen.findByRole("dialog", { name: "Job details" });
    expect(within(dialog).getByRole("region", { name: "Required Skills" })).toBeTruthy();
    expect(within(dialog).getByRole("region", { name: "Qualifications and Eligibility" })).toBeTruthy();
    expect(within(dialog).getByRole("region", { name: "Required Documents" })).toBeTruthy();
    expect(within(dialog).getByRole("region", { name: "Benefits and Perks" })).toBeTruthy();
    expect(within(dialog).getByRole("region", { name: "Work Arrangement" })).toBeTruthy();
    expect(within(dialog).getByRole("region", { name: "Compensation" })).toBeTruthy();
    // Empty Additional Information section MUST NOT render
    expect(within(dialog).queryByRole("region", { name: "Additional Information" })).toBeNull();
  });

  it("renders Job History application deadlines deterministically across locales, supports legacy field aliases, and omits invalid deadlines", async () => {
    setRole("user");
    const origToLocaleDateString = Date.prototype.toLocaleDateString;
    const localeSpy = vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (locales, options) {
      return origToLocaleDateString.call(this, locales ?? "en-US", options);
    });

    try {
      const deadlineJobs = [
        {
          id: 601,
          title: "Frontend Engineer",
          company: "Vercel",
          applicationDeadline: "2026-12-20T00:00:00Z",
          visibility: "GLOBAL",
          createdAt: "2026-12-06T10:00:00Z",
          canDelete: false,
          canRestore: false,
        },
        {
          id: 602,
          title: "Platform Engineer",
          company: "Linear",
          application_deadline: "2027-01-15T00:00:00Z",
          visibility: "PRIVATE",
          createdAt: "2026-12-05T10:00:00Z",
          canDelete: true,
          canRestore: false,
        },
        {
          id: 603,
          title: "AI Systems Engineer",
          company: "Anthropic",
          applicationDeadline: null,
          structuredDetails: {
            jobDetails: { applicationDeadline: "2027-02-05T00:00:00Z" },
          },
          visibility: "GLOBAL",
          createdAt: "2026-12-04T10:00:00Z",
          canDelete: false,
          canRestore: false,
        },
        {
          id: 604,
          title: "Data Engineer",
          company: "Databricks",
          applicationDeadline: "not-a-date",
          visibility: "PRIVATE",
          createdAt: "2026-12-03T10:00:00Z",
          canDelete: true,
          canRestore: false,
        },
        {
          id: 605,
          title: "Security Engineer",
          company: "Cloudflare",
          applicationDeadline: "123",
          visibility: "PRIVATE",
          createdAt: "2026-12-02T10:00:00Z",
          canDelete: true,
          canRestore: false,
        },
      ];

      api.get.mockImplementation(async (url) => {
        if (url === "/engine/jobs/601") {
          return {
            data: {
              data: {
                id: 601,
                title: "Frontend Engineer",
                companies: { name: "Vercel" },
                visibility: "GLOBAL",
                applicationDeadline: "2026-12-20T00:00:00Z",
                skills: ["React"],
                structuredDetails: {
                  requiredSkills: ["React"],
                  jobDetails: { applicationDeadline: "2026-12-20T00:00:00Z" },
                },
                notes: [],
                reminders: [],
              },
            },
          };
        }
        if (url === "/engine/jobs/604") {
          return {
            data: {
              data: {
                id: 604,
                title: "Data Engineer",
                companies: { name: "Databricks" },
                visibility: "PRIVATE",
                applicationDeadline: "2026-02-31T00:00:00Z",
                skills: ["SQL"],
                structuredDetails: {
                  requiredSkills: ["SQL"],
                },
                notes: [],
                reminders: [],
              },
            },
          };
        }
        return {
          data: buildHistoryPayload({
            isAdmin: false,
            jobs: deadlineJobs,
            grouped: [
              {
                year: 2026,
                totalCount: deadlineJobs.length,
                months: [{ month: 12, monthName: "December", totalCount: deadlineJobs.length, jobs: deadlineJobs }],
              },
            ],
            facetsYears: [{ year: 2026, count: deadlineJobs.length, months: [{ month: 12, monthName: "December", count: deadlineJobs.length }] }],
          }),
        };
      });

      const user = userEvent.setup();
      renderWithProviders(<JobHistory />);

      await screen.findByText("Frontend Engineer");
      expect(screen.getByText(/Application deadline: 20 December 2026/i)).toBeTruthy();
      expect(screen.getByText(/Application deadline: 15 January 2027/i)).toBeTruthy();
      expect(screen.getByText(/Application deadline: 5 February 2027/i)).toBeTruthy();
      expect(screen.getAllByText(/Application deadline:/i)).toHaveLength(3);
      expect(screen.queryByText(/Invalid Date/i)).toBeNull();
      expect(screen.queryByText(/\bnull\b|\bundefined\b/i)).toBeNull();

      // JobDetailModal renders identical DD Month YYYY deadline under en-US locale
      await user.click(screen.getByRole("button", { name: "Frontend Engineer" }));
      const validDialog = await screen.findByRole("dialog", { name: "Job details" });
      expect(within(validDialog).getByText("Application Deadline")).toBeTruthy();
      expect(within(validDialog).getByText("20 December 2026")).toBeTruthy();
      await user.click(within(validDialog).getByRole("button", { name: "Close modal" }));

      // JobDetailModal safely omits malformed/calendar-overflow deadline values
      await user.click(screen.getByRole("button", { name: "Data Engineer" }));
      const invalidDialog = await screen.findByRole("dialog", { name: "Job details" });
      expect(within(invalidDialog).queryByText("Application Deadline")).toBeNull();
      expect(within(invalidDialog).queryByText(/Invalid Date/i)).toBeNull();
    } finally {
      localeSpy.mockRestore();
    }
  });
});
