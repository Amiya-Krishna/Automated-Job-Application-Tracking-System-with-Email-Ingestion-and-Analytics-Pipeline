const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "test-capabilities-secret";
process.env.NODE_ENV = "test";

const usersById = {
  1: { id: 1, name: "Normal User", email: "user@example.com", role: "user", status: "ACTIVE", tokenVersion: 0, gmailRefreshToken: null, createdAt: new Date("2026-01-01T00:00:00Z") },
  2: { id: 2, name: "Root Admin", email: "admin@example.com", role: "admin", status: "ACTIVE", tokenVersion: 0, gmailRefreshToken: null, createdAt: new Date("2026-01-01T00:00:00Z") },
};

const prismaPath = require.resolve("../../lib/prisma");
require.cache[prismaPath] = {
  id: prismaPath,
  filename: prismaPath,
  loaded: true,
  exports: {
    user: {
      findUnique: async ({ where }) => usersById[where.id] || null,
    },
    userSession: {
      findMany: async () => [],
    },
  },
};

const authRoutes = require("../../routes/authRoutes");

const app = express();
app.use(express.json());
app.use("/api/auth", authRoutes);

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/auth`;
});

test.after(() => server.close());

const tokenFor = (id) =>
  jwt.sign({ id, tv: 0, typ: "access" }, process.env.JWT_SECRET, { expiresIn: "15m" });

test("GET /api/auth/capabilities requires authentication", async () => {
  const res = await fetch(`${baseUrl}/capabilities`);
  assert.equal(res.status, 401);
});

test("GET /api/auth/capabilities returns candidate features for regular users", async () => {
  const res = await fetch(`${baseUrl}/capabilities`, {
    headers: { Authorization: `Bearer ${tokenFor(1)}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data.role, "user");
  assert.equal(body.data.portal, "user");
  assert.equal(body.data.features.resumes, true);
  assert.equal(body.data.features.resumeTailoring, true);
  assert.equal(body.data.features.candidateProfile, true);
  assert.equal(body.data.features.bookmarks, true);
  assert.equal(body.data.features.reminders, true);
  assert.equal(body.data.features.adminOverview, false);
  assert.equal(body.data.features.adminUsers, false);
  assert.ok(Array.isArray(body.data.trackedStatuses));
  assert.ok(body.data.trackedStatuses.includes("Interested"));
  assert.ok(body.data.trackedStatuses.includes("Interview Scheduled"));
});

test("GET /api/auth/capabilities disables candidate-only features and enables admin console for admins", async () => {
  const res = await fetch(`${baseUrl}/capabilities`, {
    headers: { Authorization: `Bearer ${tokenFor(2)}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data.role, "admin");
  assert.equal(body.data.portal, "admin");
  assert.equal(body.data.features.resumes, false);
  assert.equal(body.data.features.resumeTailoring, false);
  assert.equal(body.data.features.candidateProfile, false);
  assert.equal(body.data.features.bookmarks, false);
  assert.equal(body.data.features.applications, false);
  assert.equal(body.data.features.reminders, false);
  assert.equal(body.data.features.personalAnalytics, false);
  assert.equal(body.data.features.adminOverview, true);
  assert.equal(body.data.features.adminUsers, true);
  assert.equal(body.data.features.adminJobs, true);
  assert.equal(body.data.features.adminProfile, true);
  assert.equal(body.data.features.sources, true);
  assert.equal(body.data.features.companies, true);
});
