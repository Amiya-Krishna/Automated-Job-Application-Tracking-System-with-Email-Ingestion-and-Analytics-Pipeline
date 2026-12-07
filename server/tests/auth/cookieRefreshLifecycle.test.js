// Full end-to-end verification of web authentication, HttpOnly refresh cookies, CORS on
// localhost:5173 -> backend, Admin/User login, token refresh & rotation, expired/invalid/missing
// cookies, simulated browser reload after login, and logout revocation.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const cors = require("cors");

process.env.JWT_SECRET = "cookie-refresh-test-secret";
process.env.RL_LOGIN_MAX = "1000";
process.env.RL_ADMIN_LOGIN_MAX = "1000";
process.env.RL_REFRESH_MAX = "1000";
delete process.env.COOKIE_SECURE;

require("../helpers/prismaClientFallback");
try {
  const id = require.resolve(path.join(__dirname, "..", "..", "generated", "prisma", "client"));
  require.cache[id] = require.cache[id] || {
    id,
    filename: id,
    loaded: true,
    exports: { Prisma: { PrismaClientKnownRequestError: class extends Error {} }, PrismaClient: class { async $disconnect() {} } },
  };
} catch {}
const stub = (rel, exports) => {
  const id = require.resolve(path.join("..", "..", rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const { createAccountDb } = require("../helpers/accountFakePrisma");
const { T, prisma, add } = createAccountDb();
prisma.companies = prisma.companies || { count: async () => T.companies.length };
prisma.job_sources = prisma.job_sources || { count: async () => 0 };
prisma.scrapeRun = prisma.scrapeRun || { count: async () => 0 };
stub("lib/prisma", prisma);
stub("services/emailService", { sendPasswordResetEmail: async () => {} });
stub("config/google", { getOAuthClient: () => ({ revokeToken: async () => {} }) });

const express = require("express");
const { buildCorsOptions } = require("../../middleware/corsOptions");
const authMiddleware = require("../../middleware/authMiddleware");
const requireAdmin = require("../../middleware/requireAdmin");
const sessions = require("../../lib/sessions");

const app = express();
app.set("trust proxy", 1);
app.use(cors(buildCorsOptions({ allowedOrigins: ["http://localhost:5173"], nodeEnv: "development" })));
app.use(express.json());
app.use("/api/auth", require("../../routes/authRoutes"));
app.use("/api/admin", authMiddleware, requireAdmin, require("../../routes/adminRoutes"));
app.get("/api/dashboard/probe", authMiddleware, (req, res) => {
  res.json({ ok: true, userId: req.user.id, role: req.user.role });
});

let server;
let base;
test.before(async () => {
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, "localhost", r));
  base = `http://localhost:${server.address().port}`;
});
test.after(() => server.close());

const PASSWORD = "StrongPassword123!";
const hash = bcrypt.hashSync(PASSWORD, 4);
const adminUser = add.user({ name: "System Admin", email: "admin@local.test", password: hash, role: "admin" });
const normalUser = add.user({ name: "Normal User", email: "user@local.test", password: hash, role: "user" });

const WEB_ORIGIN = "http://localhost:5173";

function cookiePair(setCookieHeader) {
  assert.ok(setCookieHeader, "Expected Set-Cookie header");
  return setCookieHeader.split(";")[0];
}

async function httpCall(method, urlPath, { token, cookie, body, headers } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      Origin: WEB_ORIGIN,
      "x-client": "web",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { token } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(headers || {}),
    },
    body: body !== undefined && method !== "GET" ? JSON.stringify(body) : undefined,
  });
  let parsed = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { status: res.status, headers: res.headers, body: parsed };
}

test("1 & 3. Admin web login succeeds, issues exact CORS headers + HttpOnly localhost cookie, and grants admin access", async () => {
  // CORS preflight matches http://localhost:5173 with credentials: true and no wildcard
  const pre = await fetch(`${base}/api/auth/login`, {
    method: "OPTIONS",
    headers: {
      Origin: WEB_ORIGIN,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,x-client",
    },
  });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), WEB_ORIGIN);
  assert.equal(pre.headers.get("access-control-allow-credentials"), "true");

  const loginRes = await httpCall("POST", "/api/auth/login", {
    body: { email: adminUser.email, password: PASSWORD, rememberMe: true, role: "admin" },
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.body.user.role, "admin");
  assert.ok(loginRes.body.accessToken, "Access token returned for in-memory web use");
  assert.equal(loginRes.body.refreshToken, undefined, "Refresh token must NEVER be leaked to web JS");
  assert.equal(loginRes.headers.get("access-control-allow-origin"), WEB_ORIGIN);
  assert.equal(loginRes.headers.get("access-control-allow-credentials"), "true");

  const setCookie = loginRes.headers.get("set-cookie");
  assert.match(setCookie, /^tt_refresh=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Path=\/api\/auth/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.doesNotMatch(setCookie, /;\s*Secure/i, "Local HTTP localhost cookie must not require Secure");
  assert.doesNotMatch(setCookie, /Domain=/i, "Cookie domain must not be unnecessarily forced");

  const meRes = await httpCall("GET", "/api/auth/me", { token: loginRes.body.accessToken });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.body.user.role, "admin");

  const adminOverview = await httpCall("GET", "/api/admin/overview", { token: loginRes.body.accessToken });
  assert.equal(adminOverview.status, 200);
});

test("2. User web login succeeds, issues HttpOnly cookie, accesses user routes, and is denied admin routes", async () => {
  // User trying admin portal is rejected with 403 and no cookie
  const wrongPortal = await httpCall("POST", "/api/auth/login", {
    body: { email: normalUser.email, password: PASSWORD, role: "admin" },
  });
  assert.equal(wrongPortal.status, 403);
  assert.equal(wrongPortal.body.code, "admin_required");
  assert.equal(wrongPortal.headers.get("set-cookie"), null);

  const loginRes = await httpCall("POST", "/api/auth/login", {
    body: { email: normalUser.email, password: PASSWORD, rememberMe: true, role: "user" },
  });
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.body.user.role, "user");
  assert.ok(loginRes.body.accessToken);
  assert.match(loginRes.headers.get("set-cookie") || "", /tt_refresh=.*HttpOnly/i);

  const userRoute = await httpCall("GET", "/api/dashboard/probe", { token: loginRes.body.accessToken });
  assert.equal(userRoute.status, 200);
  assert.equal(userRoute.body.role, "user");

  const adminRoute = await httpCall("GET", "/api/admin/overview", { token: loginRes.body.accessToken });
  assert.equal(adminRoute.status, 403);
});

test("3b. Cookie options handle NODE_ENV=production on HTTP localhost cleanly vs HTTPS proxy in production", async () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    // Plain HTTP localhost must stay non-Secure + SameSite=Lax even if NODE_ENV=production is inherited locally
    const localHttp = await httpCall("POST", "/api/auth/login", {
      body: { email: normalUser.email, password: PASSWORD, role: "user" },
    });
    assert.equal(localHttp.status, 200);
    const localCookie = localHttp.headers.get("set-cookie");
    assert.match(localCookie, /SameSite=Lax/i);
    assert.doesNotMatch(localCookie, /;\s*Secure/i);

    // HTTPS reverse proxy (e.g. Render + Vercel) sets Secure + SameSite=None
    const proxiedHttps = await httpCall("POST", "/api/auth/login", {
      body: { email: normalUser.email, password: PASSWORD, role: "user" },
      headers: { "x-forwarded-proto": "https" },
    });
    assert.equal(proxiedHttps.status, 200);
    const prodCookie = proxiedHttps.headers.get("set-cookie");
    assert.match(prodCookie, /;\s*Secure/i);
    assert.match(prodCookie, /SameSite=None/i);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test("4, 5 & 9. Sending refresh cookie restores session across simulated browser reload (Admin and User) and never leaks refreshToken in JSON", async () => {
  for (const acct of [adminUser, normalUser]) {
    const loginRes = await httpCall("POST", "/api/auth/login", {
      body: { email: acct.email, password: PASSWORD, role: acct.role },
    });
    assert.equal(loginRes.status, 200);
    const initialCookie = cookiePair(loginRes.headers.get("set-cookie"));

    // Simulated browser reload: in-memory access token is lost; only HttpOnly cookie remains
    const refreshRes = await httpCall("POST", "/api/auth/refresh", {
      cookie: initialCookie,
    });
    assert.equal(refreshRes.status, 200);
    assert.ok(refreshRes.body.accessToken, "New access token issued on reload");
    assert.equal(refreshRes.body.refreshToken, undefined, "Web refresh must NOT expose refreshToken in JSON");
    assert.equal(refreshRes.body.user.role, acct.role);

    const rotatedCookie = cookiePair(refreshRes.headers.get("set-cookie"));
    assert.notEqual(rotatedCookie, initialCookie, "Refresh rotates the cookie value");

    // Restored access token authenticates /api/auth/me cleanly
    const meRes = await httpCall("GET", "/api/auth/me", { token: refreshRes.body.accessToken });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.user.role, acct.role);

    // Subsequent refresh using rotated cookie continues working seamlessly
    const secondRefresh = await httpCall("POST", "/api/auth/refresh", { cookie: rotatedCookie });
    assert.equal(secondRefresh.status, 200);
    assert.ok(secondRefresh.body.accessToken);
  }
});

test("6, 7 & 8. Refresh rejects missing, expired, and invalid cookies with 401 session_invalid (and clears dead cookies)", async () => {
  // 6. Missing cookie
  const missing = await httpCall("POST", "/api/auth/refresh");
  assert.equal(missing.status, 401);
  assert.equal(missing.body.code, "session_invalid");

  // 8. Invalid cookie value
  const invalid = await httpCall("POST", "/api/auth/refresh", {
    cookie: "tt_refresh=completely-invalid-token-payload-1234567890",
  });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.body.code, "session_invalid");
  assert.match(invalid.headers.get("set-cookie") || "", /tt_refresh=;/);

  // 7. Expired session token
  const loginRes = await httpCall("POST", "/api/auth/login", {
    body: { email: normalUser.email, password: PASSWORD, role: "user" },
  });
  const cookie = cookiePair(loginRes.headers.get("set-cookie"));
  const rawToken = decodeURIComponent(cookie.split("=")[1]);
  const sessionRow = T.sessions.find((s) => s.refreshTokenHash === sessions.hashToken(rawToken));
  assert.ok(sessionRow);
  sessionRow.expiresAt = new Date(Date.now() - 60_000);

  const expiredRes = await httpCall("POST", "/api/auth/refresh", { cookie });
  assert.equal(expiredRes.status, 401);
  assert.equal(expiredRes.body.code, "session_invalid");
  assert.match(expiredRes.headers.get("set-cookie") || "", /tt_refresh=;/);
});

test("10. Logout clears cookie and revokes session family so subsequent refresh fails with 401", async () => {
  const loginRes = await httpCall("POST", "/api/auth/login", {
    body: { email: adminUser.email, password: PASSWORD, role: "admin" },
  });
  const cookie = cookiePair(loginRes.headers.get("set-cookie"));

  const logoutRes = await httpCall("POST", "/api/auth/logout", { cookie });
  assert.equal(logoutRes.status, 200);
  assert.match(logoutRes.headers.get("set-cookie") || "", /tt_refresh=;/);

  const afterLogout = await httpCall("POST", "/api/auth/refresh", { cookie });
  assert.equal(afterLogout.status, 401);
  assert.equal(afterLogout.body.code, "session_invalid");
});
