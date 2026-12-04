import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import axios from "axios";

vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

const { default: api, refreshApi } = await import("../api");
const { AuthProvider } = await import("../context/AuthContext");
const { default: Login } = await import("../pages/Login");
const { default: AdminRoute } = await import("../components/AdminRoute");
const { default: UserRoute } = await import("../components/UserRoute");
const { clearAccessToken, clearSessionHint, getAccessToken, hasSessionHint, markSessionActive } = await import("../utils/auth");

function okResponse(config, data, status = 200) {
  return { status, statusText: "OK", headers: {}, config, data };
}

function errResponse(config, status, data) {
  return Promise.reject(
    new axios.AxiosError(data?.message || "Error", "ERR_BAD_REQUEST", config, null, {
      status,
      statusText: String(status),
      headers: {},
      config,
      data,
    }),
  );
}

describe("Web authentication & refresh lifecycle", () => {
  let cookieRefreshToken;
  let refreshCalls;
  let loginCalls;
  let meCalls;
  let slowRefreshDeferred;

  beforeEach(() => {
    vi.clearAllMocks();
    clearAccessToken();
    clearSessionHint();
    cookieRefreshToken = null;
    refreshCalls = 0;
    loginCalls = 0;
    meCalls = 0;
    slowRefreshDeferred = null;

    const adapter = async (config) => {
      const url = String(config.url || "");
      const method = String(config.method || "get").toLowerCase();

      if (url.endsWith("/auth/login") && method === "post") {
        loginCalls += 1;
        const body = typeof config.data === "string" ? JSON.parse(config.data) : config.data || {};
        const role = body.role === "admin" ? "admin" : "user";
        cookieRefreshToken = `cookie-${role}-1`;
        return okResponse(config, {
          token: `access-${role}-1`,
          accessToken: `access-${role}-1`,
          user: { id: role === "admin" ? 1 : 2, name: role === "admin" ? "Root Admin" : "User Alice", email: body.email, role },
        });
      }

      if (url.endsWith("/auth/refresh") && method === "post") {
        refreshCalls += 1;
        if (slowRefreshDeferred) {
          return slowRefreshDeferred(config);
        }
        if (!cookieRefreshToken || cookieRefreshToken === "expired" || cookieRefreshToken === "invalid") {
          return errResponse(config, 401, { message: "Session expired. Please sign in again.", code: "session_invalid" });
        }
        const role = cookieRefreshToken.includes("admin") ? "admin" : "user";
        cookieRefreshToken = `cookie-${role}-rotated`;
        return okResponse(config, {
          token: `access-${role}-refreshed`,
          accessToken: `access-${role}-refreshed`,
          user: { id: role === "admin" ? 1 : 2, name: role === "admin" ? "Root Admin" : "User Alice", email: `${role}@test.co`, role },
        });
      }

      if (url.endsWith("/auth/me") && method === "get") {
        meCalls += 1;
        const tok = config.headers?.token || config.headers?.get?.("token");
        if (!tok || tok === "expired-access") {
          return errResponse(config, 401, { message: "Session expired", code: "token_expired" });
        }
        const role = String(tok).includes("admin") ? "admin" : "user";
        return okResponse(config, {
          user: { id: role === "admin" ? 1 : 2, name: role === "admin" ? "Root Admin" : "User Alice", email: `${role}@test.co`, role },
        });
      }

      if (url.endsWith("/auth/logout") && method === "post") {
        cookieRefreshToken = null;
        return okResponse(config, { message: "Signed out" });
      }

      return okResponse(config, { data: {} });
    };

    api.defaults.adapter = adapter;
    refreshApi.defaults.adapter = adapter;
  });

  afterEach(() => {
    cleanup();
    clearAccessToken();
    clearSessionHint();
  });

  function renderAppAt(initialPath) {
    return render(
      <MemoryRouter initialEntries={[initialPath]}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/login/:role" element={<Login />} />
            <Route path="/admin" element={<AdminRoute><p>Admin Dashboard View</p></AdminRoute>} />
            <Route path="/dashboard" element={<UserRoute><p>User Dashboard View</p></UserRoute>} />
            <Route path="*" element={<p>404 Not Found</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
  }

  it("navigates from /login to /login/user and /login/admin without calling refresh prematurely", async () => {
    renderAppAt("/login");
    expect(await screen.findByText(/who is signing in/i)).toBeTruthy();
    expect(refreshCalls).toBe(0);

    fireEvent.click(screen.getByRole("link", { name: /continue as admin/i }));
    expect(await screen.findByRole("button", { name: /sign in as admin/i })).toBeTruthy();
    expect(screen.queryByText("404 Not Found")).toBeNull();
    expect(refreshCalls).toBe(0);
  });

  it("Admin login stores accessToken + session hint, sets cookie, and enters /admin without firing /auth/refresh", async () => {
    renderAppAt("/login/admin");
    fireEvent.change(await screen.findByLabelText(/email address/i), { target: { value: "admin@test.co" } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "secret12" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in as admin/i }));

    expect(await screen.findByText("Admin Dashboard View")).toBeTruthy();
    expect(loginCalls).toBe(1);
    expect(refreshCalls).toBe(0);
    expect(getAccessToken()).toBe("access-admin-1");
    expect(hasSessionHint()).toBe(true);
  });

  it("User login stores accessToken + session hint, sets cookie, and enters /dashboard without firing /auth/refresh", async () => {
    renderAppAt("/login/user");
    fireEvent.change(await screen.findByLabelText(/email address/i), { target: { value: "user@test.co" } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "secret12" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in as user/i }));

    expect(await screen.findByText("User Dashboard View")).toBeTruthy();
    expect(loginCalls).toBe(1);
    expect(refreshCalls).toBe(0);
    expect(getAccessToken()).toBe("access-user-1");
    expect(hasSessionHint()).toBe(true);
  });

  it("Restores Admin and User sessions cleanly across simulated browser reload when refresh cookie is present", async () => {
    cookieRefreshToken = "cookie-admin-1";
    markSessionActive();
    clearAccessToken();

    renderAppAt("/admin");
    expect(await screen.findByText("Admin Dashboard View")).toBeTruthy();
    expect(refreshCalls).toBe(1);
    expect(meCalls).toBe(1);
    expect(getAccessToken()).toBe("access-admin-refreshed");

    cleanup();
    clearAccessToken();
    cookieRefreshToken = "cookie-user-1";
    markSessionActive();
    refreshCalls = 0;
    meCalls = 0;

    renderAppAt("/dashboard");
    expect(await screen.findByText("User Dashboard View")).toBeTruthy();
    expect(refreshCalls).toBe(1);
    expect(meCalls).toBe(1);
    expect(getAccessToken()).toBe("access-user-refreshed");
  });

  it("Clears invalid session state and redirects to login cleanly without loops when refresh returns 401", async () => {
    cookieRefreshToken = "invalid";
    markSessionActive();
    clearAccessToken();

    renderAppAt("/dashboard");
    expect(await screen.findByText(/who is signing in/i)).toBeTruthy();
    expect(refreshCalls).toBe(1);
    expect(getAccessToken()).toBeNull();
    expect(hasSessionHint()).toBe(false);
  });

  it("Slow stale restore() finishing with 401 AFTER login() completes does NOT wipe out the new session", async () => {
    let rejectSlowRefresh;
    slowRefreshDeferred = (config) =>
      new Promise((_, reject) => {
        rejectSlowRefresh = () =>
          errResponse(config, 401, { message: "Session expired. Please sign in again.", code: "session_invalid" }).catch(reject);
      });

    markSessionActive();
    renderAppAt("/login/user");

    await waitFor(() => expect(refreshCalls).toBe(1));
    slowRefreshDeferred = null;

    fireEvent.change(await screen.findByLabelText(/email address/i), { target: { value: "user@test.co" } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: "secret12" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in as user/i }));

    expect(await screen.findByText("User Dashboard View")).toBeTruthy();

    // Now the stale initial restore() rejects late — must NOT clear the active user session!
    rejectSlowRefresh();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByText("User Dashboard View")).toBeTruthy();
    expect(getAccessToken()).toBe("access-user-1");
  });
});
