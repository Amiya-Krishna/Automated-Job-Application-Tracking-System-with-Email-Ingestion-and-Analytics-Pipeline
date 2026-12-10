import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const authState = {
  status: "authenticated",
  user: { id: 1, name: "Root Admin", email: "admin@test.dev", role: "admin" },
  isAdmin: true,
  logout: vi.fn(),
  endSession: vi.fn(),
};

vi.mock("../context/AuthContext", () => ({
  useAuth: () => authState,
}));

vi.mock("../components/NotificationBell", () => ({
  default: () => <div data-testid="notif-bell" />,
}));

vi.mock("../components/ThemeToggle", () => ({
  default: () => <div data-testid="theme-toggle" />,
}));

vi.mock("../api", () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

const { default: api } = await import("../api");
const { default: JobDiscovery } = await import("../pages/JobDiscovery");

const PLAYWRIGHT_MISSING_BROWSER_MSG =
  "Indeed discovery failed: browserType.launch: Executable doesn't exist at C:\\Users\\amiya\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1217\\chrome-win64\\chrome-headless-shell.exe\n" +
  "╔═════════════════════════════════════════════════════════════════════════╗\n" +
  "║ Looks like Playwright Test or Playwright was just installed or updated. ║\n" +
  "║ Please run the following command to download new browsers:              ║\n" +
  "║     npx playwright install                                              ║\n" +
  "║                                                                         ║\n" +
  "║ <3 Playwright Team                                                      ║\n" +
  "╚═════════════════════════════════════════════════════════════════════════╝";

const LONG_WINDOWS_PATH_MSG =
  "LinkedIn discovery failed: spawn C:\\Users\\Developer\\AppData\\Local\\Programs\\TrackTrailPlaywrightChromiumRuntimeEnvironment\\chromium_headless_shell_1217\\chrome_win64\\chrome_headless_shell_binary.exe ENOENT";

const MULTILINE_STACK_MSG =
  "Naukri discovery failed: page.goto: Timeout 30000ms exceeded.\n" +
  "=========================== logs ===========================\n" +
  'navigating to "https://www.naukri.com/software-developer-jobs?k=software&very_long_param_1234567890", waiting until "domcontentloaded"\n' +
  "============================================================\n" +
  "    at scrape (F:\\Full Stack Development\\TrackTrail\\server\\services\\jobBoards\\scrapePlatform.js:56:22)\n" +
  "    at async Object.discover (F:\\Full Stack Development\\TrackTrail\\server\\adapters\\createJobBoardAdapter.js:23:20)";

function renderDiscovery() {
  return render(
    <MemoryRouter initialEntries={["/job-discovery"]}>
      <JobDiscovery />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("JobDiscovery Run Details layout and error presentation", () => {
  it("defines CSS wrapping and grid containment rules in index.css", () => {
    const cssPath = path.resolve(process.cwd(), "src/index.css");
    const css = fs.readFileSync(cssPath, "utf8");

    expect(css).toContain(".tt-discovery-card");
    expect(css).toContain("box-sizing: border-box");
    expect(css).toContain("min-width: 0");
    expect(css).toContain("max-width: 100%");
    expect(css).toContain(".tt-discovery-error");
    expect(css).toContain("white-space: pre-wrap");
    expect(css).toContain("overflow-wrap: anywhere");
    expect(css).toContain("word-break: break-word");
  });

  it("renders Playwright ASCII-box errors, long Windows paths, stack traces, and short errors cleanly inside bounded cards", async () => {
    api.get.mockImplementation(async (url) => {
      if (url === "/scrape/runs") {
        return { data: { data: [] } };
      }
      if (url === "/scrape/runs/101") {
        return {
          data: {
            data: {
              id: 101,
              query: "Software Developer",
              status: "failed",
              createdAt: "2026-12-06T10:00:00Z",
              sources: ["indeed", "naukri", "unstop", "linkedin", "wellfound", "internshala"],
              results: {
                indeed: { status: "error", message: PLAYWRIGHT_MISSING_BROWSER_MSG, found: 0, ingested: 0 },
                naukri: { status: "error", message: MULTILINE_STACK_MSG, found: 0, ingested: 0 },
                unstop: { status: "error", message: PLAYWRIGHT_MISSING_BROWSER_MSG.replace("Indeed", "Unstop"), found: 0, ingested: 0 },
                linkedin: { status: "error", message: LONG_WINDOWS_PATH_MSG, found: 0, ingested: 0 },
                wellfound: { status: "blocked", message: "Wellfound showed a bot-check wall.", found: 0, ingested: 0 },
                internshala: { status: "error", message: "Request timed out.", found: 0, ingested: 0 },
              },
            },
          },
        };
      }
      return { data: { data: [] } };
    });

    api.post.mockResolvedValue({
      data: {
        status: "queued",
        runId: 101,
        sources: ["indeed", "naukri", "unstop", "linkedin", "wellfound", "internshala"],
      },
    });

    const { container } = renderDiscovery();
    await act(async () => {
      await Promise.resolve();
    });

    const input = screen.getByPlaceholderText(/Senior Frontend Engineer/i);
    fireEvent.change(input, { target: { value: "Software Developer" } });
    fireEvent.submit(input.closest("form"));

    await act(async () => {
      await Promise.resolve();
    });

    // Advance the 2s poll interval so RunResultsSummary renders the completed failed run
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });

    expect(screen.getByText(/Found 0 listings, imported 0 new jobs/i)).toBeTruthy();

    const cards = [...container.querySelectorAll(".tt-discovery-card")];
    expect(cards.length).toBe(6);

    const grid = cards[0].parentElement;
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).toContain("sm:grid-cols-2");
    expect(grid.className).toContain("min-w-0");

    const errorBoxes = [...container.querySelectorAll(".tt-discovery-error")];
    expect(errorBoxes.length).toBe(6);

    // Decorative Playwright box characters should be unwrapped, while full message content stays visible
    const allErrorText = errorBoxes.map((el) => el.textContent).join("\n");
    expect(allErrorText).not.toContain("╔═══");
    expect(allErrorText).not.toContain("╚═══");
    expect(allErrorText).not.toContain("===========================");
    expect(allErrorText).toContain("chrome-headless-shell.exe");
    expect(allErrorText).toContain("npx playwright install");
    expect(allErrorText).toContain("chrome_headless_shell_binary.exe");
    expect(allErrorText).toContain("scrapePlatform.js:56:22");
    expect(allErrorText).toContain("Wellfound showed a bot-check wall.");
    expect(allErrorText).toContain("Request timed out.");
  });

  it("renders all 7 provider cards in an equal-column CSS Grid so Remotive matches LinkedIn and Indeed widths", async () => {
    api.get.mockResolvedValue({ data: { data: [] } });
    const { container } = renderDiscovery();
    await act(async () => {
      await Promise.resolve();
    });

    const cards = ["remotive", "linkedin", "indeed", "naukri", "internshala", "wellfound", "unstop"].map((name) =>
      container.querySelector(`[data-provider-card="${name}"]`),
    );
    for (const card of cards) {
      expect(card).toBeTruthy();
      expect(card.className).toContain("w-full");
      expect(card.className).toContain("min-w-0");
    }

    const grid = cards[0].parentElement;
    expect(grid.className).toContain("grid");
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).toContain("sm:grid-cols-2");
    expect(grid.className).toContain("lg:grid-cols-3");
    expect(cards[0].parentElement).toBe(cards[1].parentElement);
    expect(cards[1].parentElement).toBe(cards[2].parentElement);
  });

  it("renders successful job discovery results and handles confirmed permanent deletion + failure states", async () => {
    api.get.mockImplementation(async (url) => {
      if (url === "/scrape/runs") {
        return {
          data: {
            data: [
              {
                id: 55,
                query: "React Engineer",
                location: "Remote",
                sources: ["remotive", "indeed"],
                status: "succeeded",
                createdAt: "2026-12-06T10:00:00Z",
              },
              {
                id: 56,
                query: "Go Systems Engineer",
                location: "Bengaluru",
                sources: ["linkedin"],
                status: "failed",
                createdAt: "2026-12-06T09:00:00Z",
              },
            ],
          },
        };
      }
      if (url === "/scrape/runs/102") {
        return {
          data: {
            data: {
              id: 102,
              query: "React Engineer",
              status: "succeeded",
              createdAt: "2026-12-06T10:05:00Z",
              sources: ["remotive", "indeed"],
              results: {
                remotive: { status: "ok", message: null, found: 12, ingested: 4 },
                indeed: { status: "ok", message: null, found: 8, ingested: 2 },
              },
            },
          },
        };
      }
      return { data: { data: [] } };
    });

    api.post.mockResolvedValue({
      data: { status: "queued", runId: 102, sources: ["remotive", "indeed"] },
    });

    const { container } = renderDiscovery();
    await act(async () => {
      await Promise.resolve();
    });

    const input = screen.getByPlaceholderText(/Senior Frontend Engineer/i);
    fireEvent.change(input, { target: { value: "React Engineer" } });
    fireEvent.submit(input.closest("form"));

    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });

    expect(screen.getByText(/Found 20 listings, imported 6 new jobs/i)).toBeTruthy();
    expect(screen.getByText("12 found · 4 new")).toBeTruthy();
    expect(screen.getByText("8 found · 2 new")).toBeTruthy();
    expect(container.querySelectorAll(".tt-discovery-error").length).toBe(0);

    // Cancel flow does not delete
    fireEvent.click(
      screen.getByRole("button", { name: /Permanently delete discovery run "React Engineer"/i }),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText(/This action cannot be undone/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/i }));
    expect(api.delete).not.toHaveBeenCalled();

    // Failure preserves list entry and surfaces error inside dialog
    api.delete.mockRejectedValueOnce({
      response: { data: { message: "Permission denied for run deletion" } },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Permanently delete discovery run "React Engineer"/i }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Permanent Delete/i }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText("Permission denied for run deletion")).toBeTruthy();
    const runsList = screen.getByRole("heading", { name: /Recent runs/i }).parentElement.querySelector("ul");
    expect(within(runsList).getByText(/React Engineer · Remote/i)).toBeTruthy();

    // Success shows loading state, blocks repeat click, removes row immediately
    let resolveDelete;
    api.delete.mockImplementationOnce(() => new Promise((r) => { resolveDelete = r; }));
    fireEvent.click(screen.getByRole("button", { name: /Permanent Delete/i }));
    const busyBtn = screen.getByRole("button", { name: /Deleting…/i });
    expect(busyBtn.disabled).toBe(true);
    fireEvent.click(busyBtn);
    expect(api.delete).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveDelete({ data: { message: "Run removed", data: { id: 55, permanentlyDeleted: true } } });
      await Promise.resolve();
    });

    expect(api.delete).toHaveBeenCalledWith("/scrape/runs/55");
    expect(screen.queryByText(/React Engineer · Remote/i)).toBeNull();
    expect(screen.getByText(/Go Systems Engineer · Bengaluru/i)).toBeTruthy();
  });

  it("stops polling and displays Partial status when a discovery run completes with partial results", async () => {
    api.get.mockImplementation(async (url) => {
      if (url === "/scrape/runs") return { data: { data: [] } };
      if (url === "/scrape/runs/103") {
        return {
          data: {
            data: {
              id: 103,
              query: "Platform Engineer",
              status: "partial",
              createdAt: "2026-12-06T10:10:00Z",
              sources: ["remotive", "indeed"],
              results: {
                remotive: { status: "ok", message: null, found: 5, ingested: 3 },
                indeed: { status: "blocked", message: "Indeed showed a bot-check / access wall.", found: 0, ingested: 0 },
              },
            },
          },
        };
      }
      return { data: { data: [] } };
    });
    api.post.mockResolvedValue({
      data: { status: "queued", runId: 103, sources: ["remotive", "indeed"] },
    });

    renderDiscovery();
    await act(async () => {
      await Promise.resolve();
    });

    const input = screen.getByPlaceholderText(/Senior Frontend Engineer/i);
    fireEvent.change(input, { target: { value: "Platform Engineer" } });
    fireEvent.submit(input.closest("form"));

    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });

    expect(screen.getByText("partial")).toBeTruthy();
    expect(screen.getByText("5 found · 3 new")).toBeTruthy();
    const submitBtn = screen.getByRole("button", { name: /Run discovery/i });
    expect(submitBtn.disabled).toBe(false);
  });

  it("displays Queued -> Processing -> Retry pending -> Completed states and scheduled-batch wait message without false error toast", async () => {
    let pollCount = 0;
    api.get.mockImplementation(async (url) => {
      if (url === "/scrape/runs") return { data: { data: [] } };
      if (url === "/scrape/runs/104") {
        pollCount += 1;
        if (pollCount === 1) {
          return { data: { data: { id: 104, query: "Staff Go", status: "queued", createdAt: "2026-12-10T10:00:00Z", sources: ["remotive"], results: null } } };
        }
        if (pollCount === 2) {
          return { data: { data: { id: 104, query: "Staff Go", status: "retry_pending", createdAt: "2026-12-10T10:00:00Z", sources: ["remotive"], results: null } } };
        }
        if (pollCount === 3) {
          return { data: { data: { id: 104, query: "Staff Go", status: "running", createdAt: "2026-12-10T10:00:00Z", sources: ["remotive"], results: null } } };
        }
        return {
          data: {
            data: {
              id: 104,
              query: "Staff Go",
              status: "succeeded",
              createdAt: "2026-12-10T10:00:00Z",
              sources: ["remotive"],
              results: { remotive: { status: "ok", message: null, found: 2, ingested: 2 } },
            },
          },
        };
      }
      return { data: { data: [] } };
    });
    api.post.mockResolvedValue({
      data: { status: "queued", runId: 104, sources: ["remotive"] },
    });

    const { default: toast } = await import("react-hot-toast");
    renderDiscovery();
    await act(async () => {
      await Promise.resolve();
    });

    const input = screen.getByPlaceholderText(/Senior Frontend Engineer/i);
    fireEvent.change(input, { target: { value: "Staff Go" } });
    fireEvent.submit(input.closest("form"));
    await act(async () => {
      await Promise.resolve();
    });

    // Immediately after 202 enqueue: Queued (no false success state)
    expect(screen.getByText("Queued")).toBeTruthy();
    expect(screen.getByText(/scheduled processing may take several minutes/i)).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();

    // Poll 1: still queued; Poll 2: retry_pending; Poll 3: running (Processing); Poll 4: succeeded (Completed)
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(screen.getByText("Queued")).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(screen.getByText("Retry pending")).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(screen.getByText("Processing")).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(screen.getByText("Completed")).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("Discovery run finished");
  });

  it("shows honest scheduled-batch wait guidance without toast.error when run stays queued past 45s", async () => {
    api.get.mockImplementation(async (url) => {
      if (url === "/scrape/runs") return { data: { data: [] } };
      if (url === "/scrape/runs/105") {
        return {
          data: {
            data: {
              id: 105,
              query: "Rust Engineer",
              status: "queued",
              createdAt: "2026-12-10T10:00:00Z",
              sources: ["remotive"],
              results: null,
            },
          },
        };
      }
      return { data: { data: [] } };
    });
    api.post.mockResolvedValue({
      data: { status: "queued", runId: 105, sources: ["remotive"] },
    });

    const { default: toast } = await import("react-hot-toast");
    renderDiscovery();
    await act(async () => {
      await Promise.resolve();
    });

    const input = screen.getByPlaceholderText(/Senior Frontend Engineer/i);
    fireEvent.change(input, { target: { value: "Rust Engineer" } });
    fireEvent.submit(input.closest("form"));
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(47000);
    });

    expect(screen.getByText(/Still queued — awaiting scheduled batch worker/i)).toBeTruthy();
    expect(screen.getByText(/every ~2 hours/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Refresh status/i })).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
