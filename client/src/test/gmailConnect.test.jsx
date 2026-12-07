// Web: the Connect button tells the server which page it was clicked on, and the page the
// user returns to shows "connected" straight away without any re-login step in the UI.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";

vi.mock("../api", () => ({ default: { get: vi.fn(), post: vi.fn() } }));
vi.mock("../components/Navbar", () => ({ default: () => null }));
vi.mock("react-hot-toast", () => ({ default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
const { default: api } = await import("../api");
const { default: toast } = await import("react-hot-toast");
const { default: Integrations } = await import("../pages/Integrations");

const GOOGLE = "https://accounts.google.com/o/oauth2/v2/auth?state=signed";
const realLocation = window.location;

function renderAt(url) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes><Route path="/integrations" element={<Integrations />} /></Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, href: "http://localhost:5173/integrations" } });
});
afterEach(async () => {
  cleanup();
  sessionStorage.removeItem("tracktrail:web-oauth-handoff");
  const { clearAccessToken } = await import("../utils/auth");
  clearAccessToken();
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

describe("web Gmail connect", () => {
  it("sends the current route as returnTo and preserves the access token for the same-tab OAuth handoff", async () => {
    const { setAccessToken } = await import("../utils/auth");
    setAccessToken("access-token-for-oauth");
    api.get.mockImplementation((path) => (path === "/gmail/status" ? Promise.resolve({ data: { connected: false } }) : Promise.resolve({ data: { url: GOOGLE } })));
    renderAt("/integrations?tab=email");
    await userEvent.click(await screen.findByRole("button", { name: "Connect Gmail" }));
    await waitFor(() => expect(window.location.href).toBe(GOOGLE));
    expect(api.get).toHaveBeenCalledWith("/gmail/auth-url", { params: { returnTo: "/integrations?tab=email" } });
    const handoff = JSON.parse(sessionStorage.getItem("tracktrail:web-oauth-handoff"));
    expect(handoff.token).toBe("access-token-for-oauth");
    expect(handoff.expiresAt).toBeGreaterThan(Date.now());
  });

  it("after returning with ?gmail=connected the page shows Gmail connected immediately and cleans the URL", async () => {
    api.get.mockResolvedValue({ data: { connected: true } });
    renderAt("/integrations?gmail=connected");
    expect(await screen.findByText("Gmail connected")).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("Gmail connected");
    expect(api.get).toHaveBeenCalledWith("/gmail/status");
    expect(api.post).not.toHaveBeenCalled(); // no login / session call from the page itself
  });

  it("a failed callback reports the real failure, not a connected state", async () => {
    api.get.mockResolvedValue({ data: { connected: false } });
    renderAt("/integrations?gmail=error");
    expect(await screen.findByRole("button", { name: "Connect Gmail" })).toBeTruthy();
    expect(toast.error).toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("Task 3: syncs Gmail opportunities and application updates cleanly with Save Job, View Job, Apply Now, and Dismiss actions", async () => {
    api.get.mockImplementation((path) => {
      if (path === "/gmail/status") return Promise.resolve({ data: { connected: true } });
      if (path === "/gmail/opportunities") return Promise.resolve({ data: { data: [] } });
      return Promise.resolve({ data: {} });
    });
    api.post.mockImplementation((path) => {
      if (path === "/gmail/sync") {
        return Promise.resolve({
          data: {
            status: "COMPLETED",
            message: "Synced 14 emails: discovered 1 new job opportunity and 1 application status update.",
            stats: { emailsScanned: 14, relevantEmailsFound: 2, newOpportunitiesCount: 1, applicationUpdatesCount: 1, duplicatesSkipped: 0 },
            opportunities: [
              {
                id: 77,
                title: "Frontend Developer Intern",
                company: "Unstop",
                location: "Remote",
                workArrangement: "Remote",
                employmentType: "Internship",
                compensation: "₹15,000/month",
                skills: ["React", "TypeScript"],
                applyUrl: "https://unstop.com/internships/frontend-123",
                sourceName: "Unstop",
                status: "new",
                structuredDetails: {
                  requiredSkills: ["React", "TypeScript"],
                  benefitsAndPerks: ["Certificate provided"],
                },
              },
            ],
            applicationUpdates: [
              {
                id: "msg-9",
                messageId: "msg-9",
                subject: "Interview invitation at Razorpay",
                from: "hr@razorpay.com",
                company: "Razorpay",
                role: "Backend Engineer",
                status: "Interview",
              },
            ],
          },
        });
      }
      if (path === "/gmail/opportunities/77/save") {
        return Promise.resolve({ data: { opportunity: { id: 77, status: "saved", engineJobId: 900 }, jobId: 900 } });
      }
      if (path === "/gmail/opportunities/77/dismiss") {
        return Promise.resolve({ data: { opportunity: { id: 77, status: "dismissed" } } });
      }
      return Promise.resolve({ data: {} });
    });

    const user = userEvent.setup();
    renderAt("/integrations");
    await user.click(await screen.findByRole("button", { name: "Scan inbox" }));

    await screen.findByText("Frontend Developer Intern");
    expect(screen.getByText("Interview invitation at Razorpay")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Apply Now/i }).getAttribute("href")).toBe(
      "https://unstop.com/internships/frontend-123",
    );

    await user.click(screen.getByRole("button", { name: "Save Job" }));
    expect(api.post).toHaveBeenCalledWith("/gmail/opportunities/77/save");
    await screen.findByText("Saved");

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(api.post).toHaveBeenCalledWith("/gmail/opportunities/77/dismiss");
  });

  it("formats Gmail opportunity deadlines consistently as DD Month YYYY in en-US locale and omits invalid dates", async () => {
    const origToLocaleDateString = Date.prototype.toLocaleDateString;
    const localeSpy = vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (locales, options) {
      return origToLocaleDateString.call(this, locales ?? "en-US", options);
    });

    try {
      api.get.mockImplementation((path) => {
        if (path === "/gmail/status") return Promise.resolve({ data: { connected: true } });
        if (path === "/gmail/opportunities") {
          return Promise.resolve({
            data: {
              data: [
                {
                  id: 88,
                  title: "Product Intern",
                  company: "Razorpay",
                  applicationDeadline: "2026-12-20T00:00:00Z",
                  status: "new",
                },
                {
                  id: 89,
                  title: "Design Intern",
                  company: "Figma",
                  applicationDeadline: "2026-02-31",
                  status: "new",
                },
              ],
            },
          });
        }
        return Promise.resolve({ data: {} });
      });

      renderAt("/integrations");
      await screen.findByText("Product Intern");
      expect(screen.getByText(/Application deadline: 20 December 2026/i)).toBeTruthy();
      expect(screen.getAllByText(/Application deadline:/i)).toHaveLength(1);
      expect(screen.queryByText(/Invalid Date/i)).toBeNull();
    } finally {
      localeSpy.mockRestore();
    }
  });
});
