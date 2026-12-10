const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-discovery-run-secret";

function createRunStore({
  users = [],
  runs = [],
  jobs = [],
} = {}) {
  const state = {
    users: [...users],
    runs: [...runs],
    jobs: [...jobs],
    activities: [],
  };

  const matchLt = (rowVal, cutoff) => new Date(rowVal).getTime() < new Date(cutoff).getTime();

  const db = {
    state,
    async $transaction(fn) {
      return fn(db);
    },
    user: {
      async findUnique({ where }) {
        return state.users.find((u) => u.id === Number(where.id)) || null;
      },
    },
    systemActivity: {
      async create({ data }) {
        state.activities.push(data);
        return data;
      },
    },
    scrapeRun: {
      async findUnique({ where }) {
        return state.runs.find((r) => r.id === Number(where.id)) || null;
      },
      async findFirst({ where }) {
        return (
          state.runs.find(
            (r) =>
              (where.id == null || r.id === Number(where.id)) &&
              (where.userId == null || r.userId === Number(where.userId)),
          ) || null
        );
      },
      async findMany({ where = {}, take, orderBy } = {}) {
        let out = state.runs.filter((r) => {
          if (where.userId != null && r.userId !== Number(where.userId)) return false;
          if (where.createdAt?.lt && !matchLt(r.createdAt, where.createdAt.lt)) return false;
          return true;
        });
        if (orderBy?.createdAt === "asc") {
          out = [...out].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
        } else if (orderBy?.createdAt === "desc") {
          out = [...out].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        }
        return typeof take === "number" ? out.slice(0, take) : out;
      },
      async deleteMany({ where = {} }) {
        const before = state.runs.length;
        state.runs = state.runs.filter((r) => {
          let match = true;
          if (where.id != null) {
            if (typeof where.id === "object" && Array.isArray(where.id.in)) {
              match = match && where.id.in.includes(r.id);
            } else {
              match = match && r.id === Number(where.id);
            }
          }
          if (where.userId != null) match = match && r.userId === Number(where.userId);
          if (where.createdAt?.lt) match = match && matchLt(r.createdAt, where.createdAt.lt);
          return !match;
        });
        return { count: before - state.runs.length };
      },
    },
  };

  return db;
}

test("Manual run deletion: admin deletes own run, cross-user/non-admin/bad-id/missing-id rejected, jobs preserved", async () => {
  const prismaPath = require.resolve("../../lib/prisma");
  const queuePath = require.resolve("../../queue");
  const ratePath = require.resolve("../../services/rateLimiter");
  const discPath = require.resolve("../../services/jobDiscovery");
  const svcPath = require.resolve("../../services/discoveryRunCleanupService");
  const routePath = require.resolve("../../routes/scrapeRoutes");
  const authPath = require.resolve("../../middleware/authMiddleware");
  const reqAdminPath = require.resolve("../../middleware/requireAdmin");

  const saved = {
    prisma: require.cache[prismaPath],
    queue: require.cache[queuePath],
    rate: require.cache[ratePath],
    disc: require.cache[discPath],
    svc: require.cache[svcPath],
    route: require.cache[routePath],
    auth: require.cache[authPath],
    reqAdmin: require.cache[reqAdminPath],
  };

  const store = createRunStore({
    users: [
      { id: 1, name: "Admin One", email: "a1@test.dev", role: "admin", status: "ACTIVE" },
      { id: 2, name: "Admin Two", email: "a2@test.dev", role: "admin", status: "ACTIVE" },
      { id: 3, name: "Normal User", email: "u@test.dev", role: "user", status: "ACTIVE" },
    ],
    runs: [
      { id: 10, userId: 1, query: "Node Dev", sources: ["remotive"], status: "succeeded", createdAt: new Date("2026-12-05T10:00:00Z") },
      { id: 11, userId: 2, query: "Other Admin Run", sources: ["indeed"], status: "failed", createdAt: new Date("2026-12-05T10:00:00Z") },
    ],
    jobs: [{ id: 501n, title: "Imported Node Dev", source_type: "DISCOVERY" }],
  });

  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: store };
  require.cache[queuePath] = { id: queuePath, filename: queuePath, loaded: true, exports: { connection: { status: "end" }, scrapeQueue: { add: async () => ({ id: "q1" }) } } };
  require.cache[ratePath] = { id: ratePath, filename: ratePath, loaded: true, exports: { allowAction: async () => true } };
  require.cache[discPath] = { id: discPath, filename: discPath, loaded: true, exports: { ADAPTERS: { remotive: {}, indeed: {} } } };
  delete require.cache[svcPath];
  delete require.cache[routePath];
  delete require.cache[authPath];
  delete require.cache[reqAdminPath];

  const auth = require("../../middleware/authMiddleware");
  const requireAdmin = require("../../middleware/requireAdmin");
  const scrapeRoutes = require("../../routes/scrapeRoutes");

  const app = express();
  app.use(express.json());
  app.use("/api/scrape", auth, requireAdmin, scrapeRoutes);

  const srv = http.createServer(app);
  await new Promise((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const tok = (id) => jwt.sign({ id, typ: "access" }, process.env.JWT_SECRET);

  try {
    // 1. Unauthenticated / non-admin rejected
    const anonRes = await fetch(`${base}/api/scrape/runs/10`, { method: "DELETE" });
    assert.equal(anonRes.status, 401);
    const userRes = await fetch(`${base}/api/scrape/runs/10`, {
      method: "DELETE",
      headers: { token: tok(3) },
    });
    assert.equal(userRes.status, 403);

    // 2. Invalid ID rejected with 400
    for (const badId of ["abc", "0", "-5", "1.5"]) {
      const badRes = await fetch(`${base}/api/scrape/runs/${badId}`, {
        method: "DELETE",
        headers: { token: tok(1) },
      });
      assert.equal(badRes.status, 400);
    }

    // 3. Cross-user run deletion refused (Admin 1 cannot delete Admin 2's run)
    const crossRes = await fetch(`${base}/api/scrape/runs/11`, {
      method: "DELETE",
      headers: { token: tok(1) },
    });
    assert.equal(crossRes.status, 403);
    assert.equal(store.state.runs.some((r) => r.id === 11), true);

    // 4. Nonexistent ID returns 404
    const missingRes = await fetch(`${base}/api/scrape/runs/999`, {
      method: "DELETE",
      headers: { token: tok(1) },
    });
    assert.equal(missingRes.status, 404);

    // 5. Authorized admin permanently deletes own run, disappears from GET /runs & GET /runs/:id, jobs intact
    const delRes = await fetch(`${base}/api/scrape/runs/10`, {
      method: "DELETE",
      headers: { token: tok(1) },
    });
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.data.permanentlyDeleted, true);
    assert.equal(store.state.runs.some((r) => r.id === 10), false);

    const listRes = await fetch(`${base}/api/scrape/runs`, { headers: { token: tok(1) } });
    const listJson = await listRes.json();
    assert.equal(listJson.data.length, 0);

    const detailRes = await fetch(`${base}/api/scrape/runs/10`, { headers: { token: tok(1) } });
    assert.equal(detailRes.status, 404);

    // Imported jobs were never touched
    assert.equal(store.state.jobs.length, 1);
    assert.equal(store.state.activities.some((a) => a.action === "discovery_run_deleted"), true);
  } finally {
    await new Promise((r) => srv.close(r));
    require.cache[prismaPath] = saved.prisma;
    require.cache[queuePath] = saved.queue;
    require.cache[ratePath] = saved.rate;
    require.cache[discPath] = saved.disc;
    require.cache[svcPath] = saved.svc;
    require.cache[routePath] = saved.route;
    require.cache[authPath] = saved.auth;
    require.cache[reqAdminPath] = saved.reqAdmin;
  }
});

test("Automatic 30-day cleanup: boundary, batching, idempotency, overlap guard, failure safety, and distributed lock", async () => {
  const {
    cleanupOldDiscoveryRuns,
    DISCOVERY_RUN_RETENTION_DAYS,
    DISCOVERY_RUN_RETENTION_MS,
  } = require("../../services/discoveryRunCleanupService");
  const {
    startDeletedJobCleanupScheduler,
  } = require("../../services/deletedJobCleanupService");

  assert.equal(DISCOVERY_RUN_RETENTION_DAYS, 30);

  const now = new Date("2026-12-06T12:00:00.000Z");
  const exactCutoff = new Date(now.getTime() - DISCOVERY_RUN_RETENTION_MS);

  const store = createRunStore({
    runs: [
      { id: 1, userId: 1, query: "Old 1", createdAt: new Date(exactCutoff.getTime() - 1000) },
      { id: 2, userId: 1, query: "Old 2", createdAt: new Date(exactCutoff.getTime() - 86400000) },
      { id: 3, userId: 1, query: "Old 3", createdAt: new Date(exactCutoff.getTime() - 5 * 86400000) },
      { id: 4, userId: 1, query: "Old 4", createdAt: new Date(exactCutoff.getTime() - 10 * 86400000) },
      { id: 5, userId: 1, query: "Old 5", createdAt: new Date(exactCutoff.getTime() - 20 * 86400000) },
      { id: 6, userId: 1, query: "Exact 30d boundary", createdAt: new Date(exactCutoff.getTime()) },
      { id: 7, userId: 1, query: "Fresh 29d", createdAt: new Date(exactCutoff.getTime() + 86400000) },
    ],
    jobs: [{ id: 888n, title: "Preserved Catalog Job" }],
  });

  const logs = [];
  const spyLogger = {
    info: (m) => logs.push(m),
    error: (m) => logs.push(m),
  };

  // Multi-batch cleanup (5 eligible rows with batchSize=2 => 3 batches)
  const res1 = await cleanupOldDiscoveryRuns(
    { now, batchSize: 2, logger: spyLogger, lockClient: null },
    store,
  );
  assert.equal(res1.ok, true);
  assert.equal(res1.deleted, 5);
  assert.equal(res1.batches, 3);
  assert.deepEqual(
    store.state.runs.map((r) => r.id),
    [6, 7],
    "exact 30-day boundary (createdAt === cutoff) and newer runs remain untouched",
  );
  assert.equal(store.state.jobs.length, 1, "imported jobs preserved");
  assert.ok(logs.some((l) => /\[discovery-run-cleanup\] completed deleted=5 retentionDays=30/.test(l)));

  // Idempotent on re-run
  const res2 = await cleanupOldDiscoveryRuns(
    { now, batchSize: 2, logger: spyLogger, lockClient: null },
    store,
  );
  assert.equal(res2.ok, true);
  assert.equal(res2.deleted, 0);

  // Overlapping in-process execution prevented
  let releaseGate;
  const gate = new Promise((r) => { releaseGate = r; });
  const slowDb = {
    scrapeRun: {
      findMany: async () => {
        await gate;
        return [];
      },
      deleteMany: async () => ({ count: 0 }),
    },
  };
  const firstPromise = cleanupOldDiscoveryRuns({ now, logger: spyLogger, lockClient: null }, slowDb);
  const secondResult = await cleanupOldDiscoveryRuns({ now, logger: spyLogger, lockClient: null }, slowDb);
  assert.equal(secondResult.skipped, true);
  assert.equal(secondResult.reason, "already_running");
  releaseGate();
  assert.equal((await firstPromise).ok, true);

  // Distributed Redis lock prevents concurrent worker runs and releases cleanly
  const busyRedis = {
    status: "ready",
    set: async () => null, // already locked
  };
  const lockedRes = await cleanupOldDiscoveryRuns({ now, logger: spyLogger, lockClient: busyRedis }, store);
  assert.equal(lockedRes.ok, true);
  assert.equal(lockedRes.skipped, true);
  assert.equal(lockedRes.reason, "locked_by_another_worker");

  // Failed batch does not corrupt unrelated records or throw uncaught errors
  const failingDb = {
    $transaction: async () => {
      throw new Error("Simulated cleanup failure");
    },
    scrapeRun: {
      findMany: async () => [{ id: 99 }],
    },
  };
  const failRes = await cleanupOldDiscoveryRuns({ now, logger: spyLogger, lockClient: null }, failingDb);
  assert.equal(failRes.ok, false);
  assert.match(failRes.error, /Simulated cleanup failure/);
  assert.deepEqual(store.state.runs.map((r) => r.id), [6, 7]);

  // Shared scheduler defaults to daily (24h) and cleans up cleanly via stop()
  const prevDelay = process.env.DELETED_JOB_CLEANUP_STARTUP_DELAY_MS;
  process.env.DELETED_JOB_CLEANUP_STARTUP_DELAY_MS = "600000";
  try {
    const sched = startDeletedJobCleanupScheduler({ logger: spyLogger });
    assert.equal(sched.intervalMs, 24 * 60 * 60 * 1000);
    sched.stop();
  } finally {
    if (prevDelay === undefined) delete process.env.DELETED_JOB_CLEANUP_STARTUP_DELAY_MS;
    else process.env.DELETED_JOB_CLEANUP_STARTUP_DELAY_MS = prevDelay;
  }
});

test("deleteDiscoveryRun removes waiting BullMQ job when ready, skips active jobs, and succeeds even if Redis removal fails", async () => {
  const { deleteDiscoveryRun } = require("../../services/discoveryRunCleanupService");

  const removedJobs = [];
  const store = createRunStore({
    runs: [
      { id: 30, userId: 1, query: "Queued run", bullJobId: "scrape-run-30", status: "queued", createdAt: new Date() },
      { id: 31, userId: 1, query: "Active run", bullJobId: "scrape-run-31", status: "running", createdAt: new Date() },
      { id: 32, userId: 1, query: "Redis err run", bullJobId: "scrape-run-32", status: "queued", createdAt: new Date() },
    ],
  });

  const fakeQueue = {
    opts: { connection: { status: "ready" } },
    getJob: async (jobId) => {
      if (jobId === "scrape-run-30") {
        return {
          getState: async () => "waiting",
          remove: async () => { removedJobs.push(jobId); },
        };
      }
      if (jobId === "scrape-run-31") {
        return {
          getState: async () => "active",
          remove: async () => { removedJobs.push(jobId); },
        };
      }
      if (jobId === "scrape-run-32") {
        throw new Error("Transient Redis error");
      }
      return null;
    },
  };

  const r30 = await deleteDiscoveryRun({ runId: 30, userId: 1, isAdmin: true, scrapeQueue: fakeQueue }, store);
  assert.equal(r30.permanentlyDeleted, true);
  assert.deepEqual(removedJobs, ["scrape-run-30"]);

  const r31 = await deleteDiscoveryRun({ runId: 31, userId: 1, isAdmin: true, scrapeQueue: fakeQueue }, store);
  assert.equal(r31.permanentlyDeleted, true);
  assert.deepEqual(removedJobs, ["scrape-run-30"], "active job must not be force-removed");

  const r32 = await deleteDiscoveryRun({ runId: 32, userId: 1, isAdmin: true, scrapeQueue: fakeQueue }, store);
  assert.equal(r32.permanentlyDeleted, true);
  assert.equal(store.state.runs.length, 0);
});
