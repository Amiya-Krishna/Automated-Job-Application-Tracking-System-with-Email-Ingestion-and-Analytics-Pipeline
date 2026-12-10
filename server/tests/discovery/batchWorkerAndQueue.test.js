const test = require("node:test");
const assert = require("node:assert/strict");
const EventEmitter = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-batch-worker-secret";

const { Worker } = require("bullmq");
const { QueueBase } = require("bullmq/dist/cjs/classes/queue-base");
const { spawn } = require("node:child_process");
const net = require("node:net");
const {
  resolveRedisUrl,
  isTlsRedisUrl,
  buildRedisOptions,
  normalizeKeepJobsOption,
  buildWorkerRetentionOptions,
  createQueue,
} = require("../../queue");
const { redactSecrets } = require("../../utils/structuredLog");
const {
  parseBatchConfig,
  assertSafeBatchEnvironment,
  inspectQueueBacklog,
  reconcileOrphanedScrapeRuns,
  reconcileStaleQueuedScrapeJobs,
  shutdownStageWorker,
  runBatchWorker,
} = require("../../batchWorker");
const { processScrapeJob, createScrapeWorker } = require("../../workers/scrapeWorker");
const { processMatchJob, createMatchWorker } = require("../../workers/matchWorker");
const { createIngestWorker } = require("../../workers/ingestWorker");
const { createAnalyticsWorker } = require("../../workers/analyticsWorker");
const applyWorker = require("../../workers/applyWorker");
const { runDiscovery } = require("../../services/jobDiscovery");

// ---------------------------------------------------------------------------
// 1. Redis / Upstash TLS URL parsing & secret redaction
// ---------------------------------------------------------------------------
test("Queue config: resolves Upstash rediss:// TLS URLs, trims whitespace, sets SNI, and redacts credentials", () => {
  const url = resolveRedisUrl({
    REDIS_URL: "  REDISS://default:upstash-secret-token@subtle-panda-12345.upstash.io:6379  ",
  });
  assert.equal(url, "rediss://default:upstash-secret-token@subtle-panda-12345.upstash.io:6379");
  assert.equal(isTlsRedisUrl(url, {}), true);

  const workerOpts = buildRedisOptions(url, { enableOfflineQueue: true, testMode: false }, {});
  assert.equal(workerOpts.maxRetriesPerRequest, null);
  assert.equal(workerOpts.enableOfflineQueue, true);
  assert.equal(workerOpts.lazyConnect, false);
  assert.deepEqual(workerOpts.tls, { servername: "subtle-panda-12345.upstash.io" });

  const hostFallbackUrl = resolveRedisUrl({
    REDIS_HOST: "my-redis.internal",
    REDIS_PORT: "6380",
    REDIS_TLS: "true",
    REDIS_USERNAME: "default",
    REDIS_PASSWORD: "s3cr3t/value",
  });
  assert.equal(hostFallbackUrl, "rediss://default:s3cr3t%2Fvalue@my-redis.internal:6380");

  const redacted = redactSecrets(
    "ERR connecting to rediss://default:upstash-secret-token@subtle-panda-12345.upstash.io:6379",
  );
  assert.equal(redacted.includes("upstash-secret-token"), false);
  assert.ok(redacted.includes("rediss://default:***@subtle-panda-12345.upstash.io:6379"));
});

// ---------------------------------------------------------------------------
// 2. Batch worker config validation & apply-queue protection
// ---------------------------------------------------------------------------
test("Batch config: enforces bounds, rejects unknown queues, and excludes apply unless explicitly allowed", () => {
  const defaults = parseBatchConfig([], {});
  assert.deepEqual(defaults.queues, ["scrape", "ingest", "match", "analytics"]);
  assert.equal(defaults.maxJobs, 25);
  assert.equal(defaults.maxDurationMs, 480_000);
  assert.equal(defaults.checkOnly, false);

  const parsed = parseBatchConfig(
    ["--check-only", "--max-jobs", "9999", "--max-duration-ms=2000", "--queues", "scrape,apply,match"],
    {},
  );
  assert.equal(parsed.checkOnly, true);
  assert.equal(parsed.maxJobs, 500);
  assert.equal(parsed.maxDurationMs, 2000);
  assert.deepEqual(parsed.queues, ["scrape", "match"]);

  const withApply = parseBatchConfig(["--queues", "apply", "--allow-apply"], {});
  assert.deepEqual(withApply.queues, ["apply"]);

  assert.throws(() => parseBatchConfig(["--queues", "nonexistent"], {}), /Unsupported batch queue/);
  assert.throws(() => parseBatchConfig(["--queues", "apply"], {}), /No valid queues/);
});

// ---------------------------------------------------------------------------
// 3. scrapeWorker retry_pending vs terminal failure, idempotency & stalled limit
// ---------------------------------------------------------------------------
test("scrapeWorker: sets retry_pending on retryable failure, succeeded on retry, and skips already-finalized runs", async () => {
  const state = {
    run: { id: 77, userId: 1, status: "queued", results: {}, finishedAt: null },
  };
  const fakeDb = {
    scrapeRun: {
      findUnique: async ({ where }) => (where.id === 77 ? { ...state.run } : null),
      update: async ({ where, data }) => {
        if (where.id !== 77) throw new Error("not found");
        Object.assign(state.run, data);
        return { ...state.run };
      },
    },
  };

  // Attempt 1 of 2 throws transient error -> status becomes retry_pending (NOT terminal failed!)
  await assert.rejects(
    () =>
      processScrapeJob(
        {
          id: "scrape-run-77",
          attemptsMade: 0,
          opts: { attempts: 2 },
          data: { scrapeRunId: 77, query: "backend", location: "Remote", sources: ["remotive"], limit: 5 },
        },
        {
          db: fakeDb,
          runDiscoveryFn: async () => {
            throw new Error("Transient Redis/DB network reset");
          },
        },
      ),
    /Transient Redis\/DB network reset/,
  );
  assert.equal(state.run.status, "retry_pending");
  assert.equal(state.run.finishedAt, null);
  assert.equal(state.run.results.error.errorCategory, "retry_pending");

  // Attempt 2 of 2 succeeds -> status becomes succeeded
  const okResult = await processScrapeJob(
    {
      id: "scrape-run-77",
      attemptsMade: 1,
      opts: { attempts: 2 },
      data: { scrapeRunId: 77, query: "backend", location: "Remote", sources: ["remotive"], limit: 5 },
    },
    {
      db: fakeDb,
      runDiscoveryFn: async ({ scrapeRunId }) => {
        await fakeDb.scrapeRun.update({
          where: { id: scrapeRunId },
          data: { status: "succeeded", results: { remotive: { status: "ok", found: 3, ingested: 2 } }, finishedAt: new Date() },
        });
        return { status: "succeeded", results: { remotive: { status: "ok", found: 3, ingested: 2 } } };
      },
    },
  );
  assert.equal(okResult.status, "succeeded");
  assert.equal(state.run.status, "succeeded");

  // Duplicate delivery after completion -> skipped idempotently without calling runDiscoveryFn again
  let calledAgain = false;
  const dupRes = await processScrapeJob(
    {
      id: "scrape-run-77",
      attemptsMade: 0,
      opts: { attempts: 2 },
      data: { scrapeRunId: 77, query: "backend", location: "Remote", sources: ["remotive"], limit: 5 },
    },
    {
      db: fakeDb,
      runDiscoveryFn: async () => {
        calledAgain = true;
        return { status: "succeeded", results: {} };
      },
    },
  );
  assert.equal(dupRes.skipped, true);
  assert.equal(calledAgain, false);

  // Terminal failure when retries exhausted
  state.run = { id: 77, userId: 1, status: "running", results: {}, finishedAt: null };
  await assert.rejects(
    () =>
      processScrapeJob(
        {
          id: "scrape-run-77",
          attemptsMade: 1,
          opts: { attempts: 2 },
          data: { scrapeRunId: 77, query: "backend", location: "Remote", sources: ["remotive"], limit: 5 },
        },
        {
          db: fakeDb,
          runDiscoveryFn: async () => {
            throw new Error("Fatal crash on final attempt");
          },
        },
      ),
    /Fatal crash on final attempt/,
  );
  assert.equal(state.run.status, "failed");
  assert.ok(state.run.finishedAt instanceof Date);

  // Unrecoverable malformed payload immediately fails without retries
  await assert.rejects(
    () => processScrapeJob({ id: "bad", attemptsMade: 0, opts: { attempts: 2 }, data: { scrapeRunId: 77 } }, { db: fakeDb }),
    (err) => err.name === "UnrecoverableError",
  );
});

test("scrapeWorker .on('failed') reconciles stalled-limit UnrecoverableError when processor was bypassed", async () => {
  const runs = { 88: { id: 88, status: "running", finishedAt: null, results: {} } };
  const fakeDb = {
    scrapeRun: {
      findUnique: async ({ where }) => (runs[where.id] ? { ...runs[where.id] } : null),
      update: async ({ where, data }) => {
        Object.assign(runs[where.id], data);
        return runs[where.id];
      },
    },
  };
  const fakeConn = new EventEmitter();
  fakeConn.status = "ready";
  fakeConn.options = {};
  fakeConn.connect = async () => {};
  fakeConn.disconnect = () => {
    fakeConn.status = "end";
  };
  fakeConn.quit = async () => {
    fakeConn.status = "end";
  };
  fakeConn.defineCommand = () => {};
  fakeConn.info = async () => "redis_version:7.2.0\r\nmaxmemory_policy:noeviction\r\n";
  fakeConn.duplicate = () => fakeConn;

  const w = createScrapeWorker({
    connection: fakeConn,
    autorun: false,
    db: fakeDb,
  });

  try {
    const err = new Error("job stalled more than allowable limit");
    err.name = "UnrecoverableError";
    w.emit("failed", { id: "scrape-run-88", attemptsMade: 1, opts: { attempts: 2 }, data: { scrapeRunId: 88 } }, err);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(runs[88].status, "failed");
    assert.equal(runs[88].results.error.errorCategory, "stalled_limit_exceeded");
    assert.ok(runs[88].finishedAt instanceof Date);
  } finally {
    await w.close(true).catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// 4. Discovery retry idempotency: no duplicate job rows on retry
// ---------------------------------------------------------------------------
test("Discovery retry idempotency: re-running discovery with same externalJobId updates in place with zero duplicates", async () => {
  const { ingestJob } = require("../../services/ingestionService");
  const prismaPath = require.resolve("../../lib/prisma");
  const queuePath = require.resolve("../../queue");
  const sysPath = require.resolve("../../services/systemActivityService");

  const saved = {
    prisma: require.cache[prismaPath],
    queue: require.cache[queuePath],
    sys: require.cache[sysPath],
  };

  const mem = {
    sources: [{ id: 3, name: "remotive", scope: "global" }],
    companies: [],
    jobs: [],
    runs: { 501: { id: 501, userId: 1, status: "queued", results: {} } },
  };

  const fakePrisma = {
    withDbRetry: async (fn) => fn(0),
    scrapeRun: {
      findUnique: async ({ where }) => mem.runs[where.id] || null,
      update: async ({ where, data }) => Object.assign(mem.runs[where.id], data),
    },
    query: async (sql, params = []) => {
      if (/FROM job_sources/i.test(sql)) {
        return { rows: mem.sources.filter((s) => s.name === params[0]) };
      }
      if (/INSERT INTO companies/i.test(sql)) {
        let c = mem.companies.find((x) => x.normalized_name === params[1]);
        if (!c) {
          c = { id: mem.companies.length + 1, name: params[0], normalized_name: params[1] };
          mem.companies.push(c);
        }
        return { rows: [{ id: c.id }] };
      }
      if (/SELECT id FROM jobs\s+WHERE content_hash/i.test(sql)) {
        const hit = mem.jobs.find((j) => j.content_hash === params[0] && j.deleted_at == null);
        return { rows: hit ? [{ id: hit.id }] : [] };
      }
      if (/SELECT id, normalized_title, description FROM jobs/i.test(sql)) {
        return { rows: [] };
      }
      if (/INSERT INTO jobs/i.test(sql)) {
        const isDup = /'duplicate'/.test(sql);
        const sourceId = isDup ? params[6] : params[6];
        const extId = isDup ? params[8] : params[8];
        const existing = mem.jobs.find((j) => j.source_id === sourceId && j.external_job_id === extId && j.deleted_at == null);
        if (existing) {
          return isDup ? { rows: [] } : { rows: [{ id: existing.id }] };
        }
        const row = {
          id: BigInt(mem.jobs.length + 1),
          company_id: params[0],
          title: params[1],
          source_id: sourceId,
          external_job_id: extId,
          content_hash: isDup ? params[11] : params[10],
          status: isDup ? "duplicate" : "new",
          deleted_at: null,
        };
        mem.jobs.push(row);
        return { rows: [{ id: row.id }] };
      }
      return { rows: [] };
    },
  };

  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };
  require.cache[queuePath] = { id: queuePath, filename: queuePath, loaded: true, exports: { matchQueue: null, isQueueReady: () => false } };
  require.cache[sysPath] = { id: sysPath, filename: sysPath, loaded: true, exports: { logSystemActivity: async () => null } };
  for (const mod of ["../../services/dedupService", "../../services/ingestionService"]) {
    delete require.cache[require.resolve(mod)];
  }

  try {
    const { ingestJob: isolatedIngest } = require("../../services/ingestionService");
    const listings = [
      {
        title: "Distributed Systems Engineer",
        company: "Acme Cloud",
        description: "Build reliable PostgreSQL and Redis queues.",
        sourceUrl: "https://remotive.com/remote-jobs/1001",
        externalJobId: "1001",
      },
    ];
    const adapter = {
      remotive: { discover: async () => ({ source: "remotive", status: "ok", jobs: listings }) },
    };

    const r1 = await runDiscovery(
      { scrapeRunId: 501, query: "distributed", sources: ["remotive"], limit: 5, retryCount: 0 },
      { db: fakePrisma, adapters: adapter, ingestFn: isolatedIngest },
    );
    assert.equal(r1.status, "succeeded");
    assert.equal(r1.results.remotive.importedCount, 1);
    assert.equal(mem.jobs.length, 1);

    // Retry / second pass of the same discovery payload
    const r2 = await runDiscovery(
      { scrapeRunId: 501, query: "distributed", sources: ["remotive"], limit: 5, retryCount: 1 },
      { db: fakePrisma, adapters: adapter, ingestFn: isolatedIngest },
    );
    assert.equal(r2.status, "succeeded");
    assert.equal(r2.results.remotive.importedCount, 0);
    assert.equal(r2.results.remotive.duplicateCount, 1);
    assert.equal(mem.jobs.length, 1, "retry must never insert duplicate job row");
    assert.equal(mem.companies.length, 1, "retry must never insert duplicate company row");
  } finally {
    require.cache[prismaPath] = saved.prisma;
    require.cache[queuePath] = saved.queue;
    require.cache[sysPath] = saved.sys;
    for (const mod of ["../../services/dedupService", "../../services/ingestionService"]) {
      delete require.cache[require.resolve(mod)];
    }
    assert.ok(ingestJob);
  }
});

// ---------------------------------------------------------------------------
// 5. scrapeRoutes queue-unavailable / enqueue-failure safety
// ---------------------------------------------------------------------------
test("scrapeRoutes: returns 503 without orphaned ScrapeRun when queue is down, and marks failed if add() throws", async () => {
  const prismaPath = require.resolve("../../lib/prisma");
  const queuePath = require.resolve("../../queue");
  const ratePath = require.resolve("../../services/rateLimiter");
  const discPath = require.resolve("../../services/jobDiscovery");
  const routePath = require.resolve("../../routes/scrapeRoutes");
  const authPath = require.resolve("../../middleware/authMiddleware");
  const reqAdminPath = require.resolve("../../middleware/requireAdmin");

  const saved = {
    prisma: require.cache[prismaPath],
    queue: require.cache[queuePath],
    rate: require.cache[ratePath],
    disc: require.cache[discPath],
    route: require.cache[routePath],
    auth: require.cache[authPath],
    reqAdmin: require.cache[reqAdminPath],
  };

  const runs = [];
  let nextRunId = 1;
  let queueReady = false;
  let shouldThrowOnAdd = false;
  let shouldThrowOnPersistJobId = false;

  const store = {
    user: { findUnique: async () => ({ id: 1, role: "admin", status: "ACTIVE", tokenVersion: 0 }) },
    scrapeRun: {
      create: async ({ data }) => {
        const row = { id: nextRunId++, ...data, createdAt: new Date() };
        runs.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        if (shouldThrowOnPersistJobId && data?.bullJobId) {
          throw new Error("Transient DB error writing bullJobId");
        }
        const row = runs.find((r) => r.id === where.id);
        Object.assign(row, data);
        return row;
      },
    },
  };

  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: store };
  require.cache[queuePath] = {
    id: queuePath,
    filename: queuePath,
    loaded: true,
    exports: {
      connection: { status: "end" },
      isQueueReady: () => queueReady,
      scrapeQueue: {
        opts: { connection: { status: "end" } },
        add: async (_name, _data, opts) => {
          if (shouldThrowOnAdd) throw new Error("Redis write timeout");
          return { id: opts.jobId };
        },
      },
    },
  };
  require.cache[ratePath] = { id: ratePath, filename: ratePath, loaded: true, exports: { allowAction: async () => true } };
  require.cache[discPath] = { id: discPath, filename: discPath, loaded: true, exports: { ADAPTERS: { remotive: {} } } };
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
  const tok = jwt.sign({ id: 1, typ: "access", tv: 0 }, process.env.JWT_SECRET);

  try {
    // 1. Redis offline -> 503 and ZERO ScrapeRun rows created
    const resDown = await fetch(`${base}/api/scrape/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", token: tok },
      body: JSON.stringify({ query: "node", sources: ["remotive"] }),
    });
    assert.equal(resDown.status, 503);
    assert.equal(runs.length, 0);

    // 2. Redis ready but scrapeQueue.add throws -> 503 and ScrapeRun marked failed (never left queued!)
    queueReady = true;
    shouldThrowOnAdd = true;
    const resAddFail = await fetch(`${base}/api/scrape/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", token: tok },
      body: JSON.stringify({ query: "node", sources: ["remotive"] }),
    });
    assert.equal(resAddFail.status, 503);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, "failed");
    assert.equal(runs[0].results.error.errorCategory, "queue_enqueue_failed");

    // 3. Healthy enqueue -> 202 with deterministic bullJobId
    shouldThrowOnAdd = false;
    const resOk = await fetch(`${base}/api/scrape/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", token: tok },
      body: JSON.stringify({ query: "node", sources: ["remotive"] }),
    });
    assert.equal(resOk.status, 202);
    assert.equal(runs[1].status, "queued");
    assert.equal(runs[1].bullJobId, "scrape-run-2");

    // 4. Queue enqueue succeeded, post-enqueue bullJobId persist throws -> STILL returns 202
    shouldThrowOnPersistJobId = true;
    const resPersistErr = await fetch(`${base}/api/scrape/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json", token: tok },
      body: JSON.stringify({ query: "rust", sources: ["remotive"] }),
    });
    assert.equal(resPersistErr.status, 202);
    assert.equal(runs[2].status, "queued");
    assert.equal(runs[2].bullJobId, undefined);
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    require.cache[prismaPath] = saved.prisma;
    require.cache[queuePath] = saved.queue;
    require.cache[ratePath] = saved.rate;
    require.cache[discPath] = saved.disc;
    require.cache[routePath] = saved.route;
    require.cache[authPath] = saved.auth;
    require.cache[reqAdminPath] = saved.reqAdmin;
  }
});

// ---------------------------------------------------------------------------
// 6. Batch worker harness: bounded jobs, duration, signals, concurrency & orphan recovery
// ---------------------------------------------------------------------------
function createInMemoryQueueHarness() {
  const queues = new Map();

  function getBucket(name) {
    if (!queues.has(name)) {
      queues.set(name, {
        wait: [],
        active: [],
        delayed: [],
        failed: [],
        completed: [],
        byId: new Map(),
      });
    }
    return queues.get(name);
  }

  function addJob(name, jobData, opts = {}) {
    const b = getBucket(name);
    const id = opts.jobId || `${name}-${b.byId.size + 1}`;
    const job = {
      id,
      name,
      data: jobData,
      opts: { attempts: opts.attempts || 1, delay: opts.delay || 0 },
      attemptsMade: 0,
      runAt: Date.now() + (opts.delay || 0),
    };
    b.byId.set(id, job);
    if (opts.delay > 0) b.delayed.push(job);
    else b.wait.push(job);
    return job;
  }

  function createQueueClient(name) {
    const b = getBucket(name);
    return {
      name,
      async getJobCounts() {
        return {
          wait: b.wait.length,
          active: b.active.length,
          delayed: b.delayed.length,
          prioritized: 0,
          paused: 0,
        };
      },
      async getDelayedCount(cutoffMs) {
        return b.delayed.filter((j) => j.runAt < cutoffMs).length;
      },
      async getJob(id) {
        const j = b.byId.get(id);
        if (!j) return null;
        return {
          ...j,
          async getState() {
            if (b.wait.includes(j)) return "waiting";
            if (b.active.includes(j)) return "active";
            if (b.delayed.includes(j)) return "delayed";
            if (b.failed.includes(j)) return "failed";
            if (b.completed.includes(j)) return "completed";
            return "unknown";
          },
        };
      },
      async close() {},
    };
  }

  function createWorkerFactory(name, processor) {
    return ({ concurrency = 1 } = {}) => {
      const b = getBucket(name);
      const emitter = new EventEmitter();
      emitter.name = name;
      emitter.concurrency = concurrency;
      let paused = false;
      let closed = false;
      let running = false;
      const inFlight = new Set();

      emitter.pause = async () => {
        paused = true;
      };
      emitter.resume = async () => {
        paused = false;
      };
      emitter.close = async (force = false) => {
        paused = true;
        closed = true;
        if (!force && inFlight.size > 0) {
          await Promise.allSettled([...inFlight]);
        }
      };
      emitter.run = async () => {
        running = true;
        while (!closed) {
          const now = Date.now();
          for (let i = b.delayed.length - 1; i >= 0; i -= 1) {
            if (b.delayed[i].runAt <= now) {
              const [promoted] = b.delayed.splice(i, 1);
              b.wait.push(promoted);
            }
          }

          while (!paused && !closed && inFlight.size < emitter.concurrency && b.wait.length > 0) {
            const job = b.wait.shift();
            b.active.push(job);
            emitter.emit("active", job);
            const p = (async () => {
              try {
                const res = await processor(job, { addJob });
                const idx = b.active.indexOf(job);
                if (idx !== -1) b.active.splice(idx, 1);
                b.completed.push(job);
                emitter.emit("completed", job, res);
              } catch (err) {
                const idx = b.active.indexOf(job);
                if (idx !== -1) b.active.splice(idx, 1);
                job.attemptsMade += 1;
                if (err?.name !== "UnrecoverableError" && job.attemptsMade < (job.opts?.attempts || 1)) {
                  job.runAt = Date.now() + 50;
                  b.delayed.push(job);
                } else {
                  b.failed.push(job);
                }
                emitter.emit("failed", job, err);
              } finally {
                inFlight.delete(p);
              }
            })();
            inFlight.add(p);
          }

          if (inFlight.size > 0) {
            await Promise.race([...inFlight]);
          } else {
            await new Promise((r) => setTimeout(r, 20));
          }
        }
        running = false;
      };
      emitter.isRunning = () => running;
      return emitter;
    };
  }

  return { getBucket, addJob, createQueueClient, createWorkerFactory };
}

function makeFakeRedisConn() {
  const conn = new EventEmitter();
  conn.status = "ready";
  conn.quit = async () => {
    conn.status = "end";
  };
  conn.disconnect = () => {
    conn.status = "end";
  };
  return conn;
}

test("Batch worker: --check-only inspects queues and writes GITHUB_OUTPUT without opening workers or DB", async () => {
  const h = createInMemoryQueueHarness();
  h.addJob("scrape", { scrapeRunId: 1 });
  const outPath = path.join(os.tmpdir(), `gh-out-${process.pid}-${Date.now()}.txt`);
  const prevOut = process.env.GITHUB_OUTPUT;
  process.env.GITHUB_OUTPUT = outPath;
  let dbConnected = false;

  try {
    const res = await runBatchWorker(
      { checkOnly: true, queues: ["scrape", "match"] },
      {
        createRedisConnFn: makeFakeRedisConn,
        createQueueFn: (name) => h.createQueueClient(name),
        closeQueuesFn: async () => {},
        connectDbFn: async () => { dbConnected = true; },
        seedSourcesFn: async () => {},
        disconnectDbFn: async () => {},
        sharedQueueConn: null,
        registerSignals: false,
      },
    );
    assert.equal(res.exitCode, 0);
    assert.equal(res.hasWork, true);
    assert.equal(res.needsBrowser, true);
    assert.equal(dbConnected, false);
    const outputText = fs.readFileSync(outPath, "utf8");
    assert.match(outputText, /has_work=true/);
    assert.match(outputText, /needs_browser=true/);
  } finally {
    if (prevOut === undefined) delete process.env.GITHUB_OUTPUT;
    else process.env.GITHUB_OUTPUT = prevOut;
    fs.rmSync(outPath, { force: true });
  }
});

test("Batch worker: drains scrape -> downstream match concurrently, respects maxJobs, and exits cleanly", async () => {
  const h = createInMemoryQueueHarness();
  const processed = [];
  let maxConcurrentMatch = 0;
  let activeMatch = 0;

  h.addJob("scrape", { scrapeRunId: 10 });
  h.addJob("scrape", { scrapeRunId: 11 });

  const workerFactories = {
    scrape: h.createWorkerFactory("scrape", async (job, { addJob }) => {
      processed.push(`scrape:${job.data.scrapeRunId}`);
      addJob("match", { jobId: job.data.scrapeRunId * 10 });
      addJob("match", { jobId: job.data.scrapeRunId * 10 + 1 });
    }),
    match: h.createWorkerFactory("match", async (job) => {
      activeMatch += 1;
      maxConcurrentMatch = Math.max(maxConcurrentMatch, activeMatch);
      await new Promise((r) => setTimeout(r, 30));
      processed.push(`match:${job.data.jobId}`);
      activeMatch -= 1;
    }),
    ingest: h.createWorkerFactory("ingest", async () => {}),
    analytics: h.createWorkerFactory("analytics", async () => {}),
  };

  // Run with maxJobs=4 -> 2 scrapes + 2 of the 4 downstream match jobs -> stops cleanly leaving 2 in Redis
  const res1 = await runBatchWorker(
    { queues: ["scrape", "ingest", "match", "analytics"], maxJobs: 4, maxDurationMs: 10_000, defaultConcurrency: 2 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => h.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      workerFactories,
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );

  assert.equal(res1.exitCode, 0);
  assert.equal(res1.stopReason, "max_jobs_reached");
  assert.equal(res1.claimedJobs, 4);
  assert.equal(h.getBucket("match").wait.length, 2, "remaining 2 match jobs stay safely queued");

  // Second batch drains remaining 2 match jobs concurrently and exits drained
  const res2 = await runBatchWorker(
    { queues: ["scrape", "ingest", "match", "analytics"], maxJobs: 10, maxDurationMs: 10_000, defaultConcurrency: 2 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => h.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      workerFactories,
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );
  assert.equal(res2.exitCode, 0);
  assert.equal(res2.stopReason, "drained");
  assert.equal(res2.claimedJobs, 2);
  assert.equal(maxConcurrentMatch, 2, "concurrent match worker processed 2 jobs concurrently");
  assert.equal(h.getBucket("match").wait.length, 0);
  assert.equal(processed.filter((x) => x.startsWith("match:")).length, 4);
});

test("Batch worker: enforces maxDurationMs with bounded forced close on hung jobs, and handles SIGTERM gracefully", async () => {
  const h = createInMemoryQueueHarness();
  h.addJob("scrape", { scrapeRunId: 201 });

  let forcedCloseCalled = false;
  const hungFactory = () => {
    const emitter = new EventEmitter();
    emitter.name = "scrape";
    emitter.concurrency = 1;
    emitter.pause = async () => {};
    emitter.close = async (force) => {
      if (force) {
        forcedCloseCalled = true;
        return;
      }
      // Simulate hung browser page never finishing gracefully
      await new Promise(() => {});
    };
    emitter.run = async () => {
      emitter.emit("active", { id: "hung-1" });
    };
    return emitter;
  };

  const resTimeout = await runBatchWorker(
    { queues: ["scrape"], maxJobs: 5, maxDurationMs: 500, shutdownGraceMs: 100 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => h.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      workerFactories: { scrape: hungFactory },
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );
  assert.equal(resTimeout.exitCode, 1);
  assert.equal(resTimeout.status, "failed");
  assert.equal(resTimeout.stopReason, "max_duration_reached");
  assert.equal(resTimeout.forcedShutdown, true);
  assert.equal(resTimeout.unsettledJobs, 1);
  assert.equal(forcedCloseCalled, true);

  // Signal interruption test
  const hSig = createInMemoryQueueHarness();
  hSig.addJob("match", { jobId: 1 });
  hSig.addJob("match", { jobId: 2 });
  const resSig = await runBatchWorker(
    { queues: ["match"], maxJobs: 10, maxDurationMs: 10_000, shutdownGraceMs: 500 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => hSig.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      workerFactories: {
        match: hSig.createWorkerFactory("match", async () => {
          process.emit("SIGTERM");
          await new Promise((r) => setTimeout(r, 40));
        }),
      },
      sharedQueueConn: null,
      registerSignals: true,
      db: {},
    },
  );
  assert.equal(resSig.exitCode, 0);
  assert.equal(resSig.stopReason, "signal_SIGTERM");
});

test("Batch worker: reconciles orphaned running ScrapeRuns in Postgres while preserving live BullMQ jobs", async () => {
  const now = new Date("2026-12-10T01:00:00Z");
  const rows = [
    { id: 1, status: "running", bullJobId: "scrape-run-1", startedAt: new Date("2026-12-10T00:00:00Z"), createdAt: new Date("2026-12-10T00:00:00Z"), results: {} },
    { id: 2, status: "retry_pending", bullJobId: "scrape-run-2", startedAt: new Date("2026-12-10T00:05:00Z"), createdAt: new Date("2026-12-10T00:05:00Z"), results: {} },
  ];
  const fakeDb = {
    scrapeRun: {
      findMany: async () => rows.filter((r) => ["running", "retry_pending"].includes(r.status)),
      updateMany: async ({ where, data }) => {
        const row = rows.find((r) => r.id === where.id && where.status.in.includes(r.status));
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };
  const fakeScrapeQueue = {
    getJob: async (id) => {
      if (id === "scrape-run-2") {
        return { getState: async () => "delayed" }; // still live in BullMQ!
      }
      return null; // gone from Redis -> orphaned
    },
  };

  const recon = await reconcileOrphanedScrapeRuns({
    db: fakeDb,
    scrapeQueue: fakeScrapeQueue,
    now,
    staleThresholdMs: 1_800_000,
  });
  assert.equal(recon.checked, 2);
  assert.equal(recon.reconciled, 1);
  assert.equal(rows[0].status, "failed");
  assert.equal(rows[0].results.error.errorCategory, "worker_interrupted");
  assert.equal(rows[1].status, "retry_pending", "live delayed job must NOT be marked orphaned");
});

test("Batch worker: waits briefly for short backoff retries and returns exitCode=1 on fatal infra failure", async () => {
  const h = createInMemoryQueueHarness();
  h.addJob("scrape", { scrapeRunId: 300 }, { attempts: 2 });
  let attempts = 0;

  const resRetry = await runBatchWorker(
    { queues: ["scrape"], maxJobs: 10, maxDurationMs: 5_000, retryWaitWindowMs: 2_000 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => h.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      workerFactories: {
        scrape: h.createWorkerFactory("scrape", async () => {
          attempts += 1;
          if (attempts === 1) throw new Error("transient glitch");
        }),
      },
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );
  assert.equal(resRetry.exitCode, 0);
  assert.equal(attempts, 2);
  assert.equal(resRetry.completedJobs, 1);

  const resFatal = await runBatchWorker(
    { queues: ["scrape"] },
    {
      createRedisConnFn: () => {
        const c = makeFakeRedisConn();
        c.status = "end";
        return c;
      },
      sharedQueueConn: null,
      registerSignals: false,
    },
  );
  assert.equal(resFatal.exitCode, 1);
  assert.equal(resFatal.stopReason, "fatal_error");
});

// ---------------------------------------------------------------------------
// 6b. Corrective pass regressions: real BullMQ shutdown, fresh-runner preflight,
//     env isolation, browser guard, concurrent run fencing, failed-listener flush,
//     queued orphan recovery, and workflow security/budget
// ---------------------------------------------------------------------------
test("Batch worker: real BullMQ Worker shutdown does not hang when processor stays pending and never calls close(false) first", async () => {
  // Minimal QueueBackend adapter driven by a real BullMQ Worker (real Worker.prototype.close,
  // mainLoop, lockManager, and asyncFifoQueue — zero mocking of Worker.prototype.close).
  const EventEmitter2 = require("node:events");
  const jobsServed = [];
  let backendCloseCalls = [];
  let lockExpired = false;

  const backendFactory = (name) => {
    const emitter = new EventEmitter2();
    emitter.qualifiedName = `bull:${name}`;
    emitter.keys = {
      wait: `bull:${name}:wait`,
      active: `bull:${name}:active`,
      paused: `bull:${name}:paused`,
      meta: `bull:${name}:meta`,
      events: `bull:${name}:events`,
      stalled: `bull:${name}:stalled`,
      delayed: `bull:${name}:delayed`,
      prioritized: `bull:${name}:prioritized`,
      limiter: `bull:${name}:limiter`,
      pc: `bull:${name}:pc`,
      marker: `bull:${name}:marker`,
    };
    emitter.toKey = (t) => `bull:${name}:${t}`;
    emitter.minimumBlockTimeout = 0.001;
    emitter.maximumBlockTimeout = 0.05;
    emitter.closing = false;
    emitter.waitUntilReady = async () => {};
    emitter.moveStalledJobsToWait = async () => [];
    emitter.extendLocks = async () => [];
    emitter.disconnectBlocking = async () => {};
    emitter.reconnectBlocking = async () => {};
    emitter.waitForJob = async () => {
      await new Promise((r) => setTimeout(r, 25));
      return 0;
    };
    emitter.moveToActive = async () => {
      if (jobsServed.length === 0) {
        const jobData = {
          id: "hung-real-1",
          name: "discover",
          data: JSON.stringify({ scrapeRunId: 901 }),
          opts: JSON.stringify({ attempts: 2 }),
        };
        jobsServed.push("hung-real-1");
        return [jobData, "hung-real-1", 0, 0];
      }
      return [null, null, 0, 0];
    };
    emitter.moveToCompleted = async () => {
      throw new Error("hung unfinished job must never be acknowledged completed");
    };
    emitter.close = async (force = false) => {
      backendCloseCalls.push(force);
      emitter.closing = true;
    };
    return emitter;
  };

  assert.ok(QueueBase);
  let signalAborted = false;
  const realWorker = new Worker(
    "scrape",
    async (_job, _token, signal) => {
      if (signal) {
        signal.addEventListener("abort", () => {
          signalAborted = true;
        });
      }
      // Intentionally stay pending forever (ignores completion)
      await new Promise(() => {});
    },
    {
      connection: { status: "ready", on() {}, off() {}, removeListener() {} },
      autorun: false,
      concurrency: 1,
      lockDuration: 5_000,
      stalledInterval: 5_000,
    },
    backendFactory,
  );

  // Also test runBatchWorker end-to-end with the real Worker instance!
  const h = createInMemoryQueueHarness();
  h.addJob("scrape", { scrapeRunId: 901 });

  const started = Date.now();
  const res = await runBatchWorker(
    { queues: ["scrape"], maxJobs: 5, maxDurationMs: 250, shutdownGraceMs: 120 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => h.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      workerFactories: {
        scrape: () => {
          realWorker.on("active", () => {
            lockExpired = realWorker.lockManager.closed;
          });
          return realWorker;
        },
      },
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );
  const elapsedMs = Date.now() - started;

  assert.equal(res.exitCode, 1);
  assert.equal(res.status, "failed");
  assert.equal(res.stopReason, "max_duration_reached");
  assert.equal(res.forcedShutdown, true);
  assert.equal(res.unsettledJobs, 1);
  assert.equal(res.completedJobs, 0, "hung job must never be falsely completed");
  assert.equal(lockExpired, false);
  assert.equal(realWorker.lockManager.closed, true, "lockManager must be stopped on forced close");
  assert.equal(signalAborted, true, "cancelAllJobs must fire AbortSignal on active hung job");
  assert.deepEqual(backendCloseCalls, [true], "must call Worker.close(true) directly without poisoning this.closing via close(false)");
  assert.ok(elapsedMs < 3500, `batch worker hung past deadline: elapsed=${elapsedMs}ms`);

  // Also test shutdownStageWorker explicitly against a Worker-like mock that strictly
  // enforces BullMQ's `this.closing` memoization bug if close(false) were called first.
  const closeHistory = [];
  let memoizedClosePromise = null;
  const strictBullMock = new EventEmitter();
  strictBullMock.pause = async () => {};
  strictBullMock.cancelAllJobs = () => {};
  strictBullMock.close = (force = false) => {
    closeHistory.push(force);
    if (memoizedClosePromise) return memoizedClosePromise;
    memoizedClosePromise = force ? Promise.resolve() : new Promise(() => {});
    return memoizedClosePromise;
  };
  const shutdownRes = await shutdownStageWorker({
    worker: strictBullMock,
    getActiveCount: () => 1,
    waitForIdle: async () => false,
    runPromise: new Promise(() => {}),
    shutdownGraceMs: 50,
  });
  assert.equal(shutdownRes.forcedClose, true);
  assert.deepEqual(closeHistory, [true]);
});

test("Batch worker: --check-only runs in clean isolated dir without generated Prisma client or DB", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tracktrail-clean-preflight-"));
  const outFile = path.join(tmpDir, "github_output.txt");
  fs.mkdirSync(path.join(tmpDir, "config"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "queue"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "utils"), { recursive: true });
  fs.copyFileSync(path.join(__dirname, "../../batchWorker.js"), path.join(tmpDir, "batchWorker.js"));
  fs.copyFileSync(path.join(__dirname, "../../config/loadEnv.js"), path.join(tmpDir, "config/loadEnv.js"));
  fs.copyFileSync(path.join(__dirname, "../../queue/redisConfig.js"), path.join(tmpDir, "queue/redisConfig.js"));
  fs.copyFileSync(path.join(__dirname, "../../utils/structuredLog.js"), path.join(tmpDir, "utils/structuredLog.js"));

  // Ephemeral byte-accurate RESP2 server answering ioredis + BullMQ Queue.getJobCounts without real Redis
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    let buf = Buffer.alloc(0);
    const bulk = (s) => Buffer.from(`$${Buffer.byteLength(s)}\r\n${s}\r\n`);
    const parseRespArray = (b) => {
      let pos = b.indexOf("\r\n");
      if (pos === -1 || b[0] !== 42) return null; // '*'
      const argc = Number(b.subarray(1, pos).toString("utf8"));
      pos += 2;
      const args = [];
      for (let i = 0; i < argc; i += 1) {
        if (pos >= b.length || b[pos] !== 36) return null; // '$'
        const nl = b.indexOf("\r\n", pos);
        if (nl === -1) return null;
        const len = Number(b.subarray(pos + 1, nl).toString("utf8"));
        const start = nl + 2;
        if (start + len + 2 > b.length) return null;
        args.push(b.subarray(start, start + len).toString("utf8"));
        pos = start + len + 2;
      }
      return { args, consumed: pos };
    };
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length > 0) {
        const parsed = parseRespArray(buf);
        if (!parsed) break;
        buf = buf.subarray(parsed.consumed);
        const cmd = (parsed.args[0] || "").toUpperCase();
        const sub = (parsed.args[1] || "").toUpperCase();
        if (cmd === "HELLO") {
          socket.write("-ERR unknown command 'HELLO'\r\n");
        } else if (cmd === "INFO") {
          socket.write(bulk("redis_version:7.2.0\r\nmaxmemory_policy:noeviction\r\n"));
        } else if (cmd === "AUTH" || cmd === "SELECT" || cmd === "CLIENT") {
          socket.write("+OK\r\n");
        } else if (cmd === "SCRIPT" && sub === "LOAD") {
          socket.write(bulk("0123456789012345678901234567890123456789"));
        } else if (cmd === "EVALSHA" || cmd === "EVAL") {
          socket.write("*5\r\n:1\r\n:0\r\n:0\r\n:0\r\n:0\r\n");
        } else if (cmd === "ZCOUNT") {
          socket.write(":0\r\n");
        } else if (cmd === "QUIT") {
          socket.write("+OK\r\n");
        } else {
          socket.write("+OK\r\n");
        }
      }
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  try {
    const proc = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [path.join(tmpDir, "batchWorker.js"), "--check-only", "--queues=scrape,match"],
        {
          cwd: tmpDir,
          env: {
            ...process.env,
            NODE_ENV: "production",
            GITHUB_ACTIONS: "true",
            REDIS_URL: `redis://127.0.0.1:${port}`,
            GITHUB_OUTPUT: outFile,
            NODE_PATH: path.join(__dirname, "../../node_modules"),
          },
        },
      );
      let stdout = "";
      let stderr = "";
      const killTimer = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
      child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
      child.on("error", (err) => {
        clearTimeout(killTimer);
        reject(err);
      });
      child.on("close", (status) => {
        clearTimeout(killTimer);
        resolve({ status, stdout, stderr });
      });
    });
    assert.equal(proc.status, 0, `Clean preflight exited non-zero: stderr=${proc.stderr} stdout=${proc.stdout}`);
    const out = fs.readFileSync(outFile, "utf8");
    assert.match(out, /has_work=true/);
    assert.match(out, /scrape_enabled=true/);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Batch worker: assertSafeBatchEnvironment blocks accidental local runs against remote DB/Redis unless allowed", () => {
  assert.throws(
    () =>
      assertSafeBatchEnvironment({
        env: { NODE_ENV: "development", DATABASE_URL: "postgresql://user:pass@ep-cool-host.neon.tech/neondb" },
        argv: [],
      }),
    /Refusing local batchWorker execution/,
  );
  assert.throws(
    () =>
      assertSafeBatchEnvironment({
        env: { NODE_ENV: "development", REDIS_URL: "rediss://default:tok@upstash.io:6379" },
        argv: [],
      }),
    /Refusing local batchWorker execution/,
  );
  assert.doesNotThrow(() =>
    assertSafeBatchEnvironment({
      env: { NODE_ENV: "production", GITHUB_ACTIONS: "true", REDIS_URL: "rediss://default:tok@upstash.io:6379" },
      argv: [],
    }),
  );
  assert.doesNotThrow(() =>
    assertSafeBatchEnvironment({
      env: { NODE_ENV: "development", REDIS_URL: "redis://127.0.0.1:6379", DATABASE_URL: "postgresql://localhost:5432/db" },
      argv: [],
    }),
  );
});

test("Batch worker: refuses to start scrape worker when Playwright browser is unavailable, leaving jobs safely queued", async () => {
  const h = createInMemoryQueueHarness();
  h.addJob("scrape", { scrapeRunId: 88 });
  let scrapeFactoryCalled = false;

  const res = await runBatchWorker(
    { queues: ["scrape"], maxJobs: 5, maxDurationMs: 5_000 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => h.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      hasBrowserFn: () => false,
      workerFactories: {
        scrape: () => {
          scrapeFactoryCalled = true;
          return new EventEmitter();
        },
      },
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );

  assert.equal(res.exitCode, 1);
  assert.equal(res.browserUnavailable, true);
  assert.equal(res.stopReason, "browser_unavailable");
  assert.equal(scrapeFactoryCalled, false, "scrape worker must never be started without Chromium");
  assert.equal(h.getBucket("scrape").wait.length, 1, "scrape job must stay safely in Redis wait queue");
});

test("scrapeWorker & runDiscovery: stale preempted worker cannot overwrite newer worker's terminal state", async () => {
  const row = { id: 700, userId: 1, status: "queued", startedAt: null, finishedAt: null, results: {} };
  const matchesWhere = (r, where) => {
    if (where.id !== undefined && r.id !== where.id) return false;
    if (where.status?.in && !where.status.in.includes(r.status)) return false;
    if (where.status && typeof where.status === "string" && r.status !== where.status) return false;
    if (where.startedAt && (!r.startedAt || new Date(r.startedAt).getTime() !== new Date(where.startedAt).getTime())) {
      return false;
    }
    return true;
  };
  const atomicDb = {
    withDbRetry: async (fn) => fn(0),
    scrapeRun: {
      findUnique: async ({ where }) => (where.id === 700 ? { ...row } : null),
      updateMany: async ({ where, data }) => {
        if (!matchesWhere(row, where)) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
      update: async ({ where, data }) => {
        if (where.id !== 700) throw new Error("not found");
        Object.assign(row, data);
        return { ...row };
      },
    },
  };

  let releaseStaleWorker;
  const staleGate = new Promise((r) => { releaseStaleWorker = r; });

  // Start Worker A (stale attempt 0 of 2) — freezes inside discovery
  const workerAPromise = processScrapeJob(
    { id: "scrape-run-700", attemptsMade: 0, opts: { attempts: 2 }, data: { scrapeRunId: 700, query: "go", sources: ["remotive"], limit: 5 } },
    {
      db: atomicDb,
      runDiscoveryFn: async () => {
        await staleGate;
        throw new Error("stale transient timeout");
      },
    },
  ).catch((err) => err);

  await new Promise((r) => setTimeout(r, 20));

  // Worker B preempts with newer attempt -> finishes "succeeded"
  const workerBRes = await processScrapeJob(
    { id: "scrape-run-700", attemptsMade: 1, opts: { attempts: 2 }, data: { scrapeRunId: 700, query: "go", sources: ["remotive"], limit: 5 } },
    {
      db: atomicDb,
      runDiscoveryFn: (input) =>
        runDiscovery(input, {
          db: atomicDb,
          adapters: { remotive: { discover: async () => ({ source: "remotive", status: "ok", jobs: [] }) } },
        }),
    },
  );
  assert.equal(workerBRes.status, "succeeded");
  assert.equal(row.status, "succeeded");
  const savedFinishedAt = row.finishedAt;

  // Now release Worker A -> throws retryable error, must NOT regress succeeded -> retry_pending!
  releaseStaleWorker();
  await workerAPromise;
  assert.equal(row.status, "succeeded", "stale worker failure must never overwrite newer terminal state");
  assert.equal(row.finishedAt, savedFinishedAt);

  // Also check late runDiscovery resolution directly with stale claimStartedAt
  const lateRes = await runDiscovery(
    { scrapeRunId: 700, query: "go", sources: ["remotive"], limit: 5, claimStartedAt: new Date("2020-01-01T00:00:00Z") },
    {
      db: atomicDb,
      adapters: { remotive: { discover: async () => ({ source: "remotive", status: "ok", jobs: [] }) } },
    },
  );
  assert.equal(lateRes.status, "succeeded");
});

test("scrapeWorker: awaits async 'failed' listener DB update before worker.close() returns", async () => {
  const row = { id: 89, status: "running", startedAt: new Date("2026-12-10T01:00:00Z"), finishedAt: null, results: {} };
  let persistedBeforeDisconnect = false;
  const slowDb = {
    scrapeRun: {
      findUnique: async () => ({ ...row }),
      updateMany: async ({ where, data }) => {
        await new Promise((r) => setTimeout(r, 60));
        if (where.id !== 89 || !where.status.in.includes(row.status)) return { count: 0 };
        Object.assign(row, data);
        persistedBeforeDisconnect = true;
        return { count: 1 };
      },
    },
  };
  const fakeConn = new EventEmitter();
  fakeConn.status = "ready";
  fakeConn.options = {};
  fakeConn.connect = async () => {};
  fakeConn.disconnect = () => { fakeConn.status = "end"; };
  fakeConn.quit = async () => { fakeConn.status = "end"; };
  fakeConn.defineCommand = () => {};
  fakeConn.info = async () => "redis_version:7.2.0\r\nmaxmemory_policy:noeviction\r\n";
  fakeConn.duplicate = () => fakeConn;

  const w = createScrapeWorker({ connection: fakeConn, autorun: false, db: slowDb });
  const err = new Error("job stalled more than allowable limit");
  err.name = "UnrecoverableError";
  w.emit("failed", { id: "scrape-run-89", attemptsMade: 1, opts: { attempts: 2 }, data: { scrapeRunId: 89 } }, err);
  await w.close(false);
  assert.equal(persistedBeforeDisconnect, true, "async failed listener update must flush before close() resolves");
  assert.equal(row.status, "failed");
  assert.equal(row.results.error.errorCategory, "stalled_limit_exceeded");
});

test("Batch worker: reconciles orphaned queued runs (queue_job_lost) while leaving live queued jobs intact", async () => {
  const now = new Date("2026-12-10T03:00:00Z");
  const rows = [
    { id: 10, status: "queued", bullJobId: "scrape-run-10", startedAt: null, createdAt: new Date("2026-12-10T02:40:00Z"), results: {} },
    { id: 11, status: "queued", bullJobId: "scrape-run-11", startedAt: null, createdAt: new Date("2026-12-10T02:45:00Z"), results: {} },
  ];
  const fakeDb = {
    scrapeRun: {
      findMany: async () => rows,
      updateMany: async ({ where, data }) => {
        const statuses = where.status?.in || [where.status];
        const r = rows.find((x) => x.id === where.id && statuses.includes(x.status));
        if (!r) return { count: 0 };
        Object.assign(r, data);
        return { count: 1 };
      },
    },
  };
  const fakeQueue = {
    getJob: async (id) => (id === "scrape-run-11" ? { getState: async () => "waiting" } : null),
  };

  const recon = await reconcileOrphanedScrapeRuns({ db: fakeDb, scrapeQueue: fakeQueue, now });
  assert.equal(recon.reconciled, 1);
  assert.equal(rows[0].status, "failed");
  assert.equal(rows[0].results.error.errorCategory, "queue_job_lost");
  assert.equal(rows[1].status, "queued");
});

test("GitHub workflows enforce main-branch restriction, environment protection, clean preflight order, browser safety, and free-tier cron budget", () => {
  const wfDir = path.join(__dirname, "../../../.github/workflows");
  const batchYml = fs.readFileSync(path.join(wfDir, "discovery-batch-worker.yml"), "utf8");
  const remYml = fs.readFileSync(path.join(wfDir, "reminders-cron.yml"), "utf8");
  const cleanupYml = fs.readFileSync(path.join(wfDir, "deleted-jobs-cleanup-cron.yml"), "utf8");

  // Security guards
  assert.match(batchYml, /if:\s*github\.ref\s*==\s*'refs\/heads\/main'/);
  assert.match(batchYml, /environment:\s*discovery-worker/);
  assert.match(batchYml, /GITHUB_REF.*!=.*refs\/heads\/main/);
  assert.match(batchYml, /permissions:\s*\r?\n\s*contents:\s*read/);
  assert.match(batchYml, /cancel-in-progress:\s*false/);
  assert.doesNotMatch(batchYml, /\bpull_request(_target)?\b:/);

  // Ordering: preflight before prisma:generate, Playwright driven by scrape_enabled
  const preflightIdx = batchYml.indexOf("batchWorker.js --check-only");
  const prismaIdx = batchYml.indexOf("npm run prisma:generate");
  assert.ok(preflightIdx > 0 && prismaIdx > preflightIdx);
  assert.match(batchYml, /steps\.preflight\.outputs\.scrape_enabled\s*==\s*'true'/);
  assert.match(batchYml, /BATCH_FAIL_ON_JOB_FAILURE:\s*'true'/);

  // Free-tier budget calculation (31-day max month: every 2h = 372 runs each + daily 31 <= 2000 min/mo)
  assert.match(batchYml, /cron:\s*'0 \*\/2 \* \* \*'/);
  assert.match(remYml, /cron:\s*'0 \*\/2 \* \* \*'/);
  assert.match(cleanupYml, /cron:\s*'0 2 \* \* \*'/);
  const monthlyScheduledMin = 372 + 372 + 31;
  assert.ok(monthlyScheduledMin < 1000, `Expected comfortable headroom inside 2000 free min/mo, got ${monthlyScheduledMin}`);
});

// ---------------------------------------------------------------------------
// 7. Regression tests: BullMQ KeepJobs / Lua script compatibility, lock/retry
//    lifecycle, batch partial-failure & graceful shutdown, and deleted-run safety
// ---------------------------------------------------------------------------
function createLuaContractBackendFactory({
  jobsQueue = [],
  onMoveToFinished,
  onMoveToDelayed,
} = {}) {
  const { Unpackr } = require("msgpackr");
  const unpackr = new Unpackr({ useRecords: false });
  const locks = new Map();
  const active = new Set();
  const byId = new Map();
  const delayed = [];
  const completed = [];
  const failed = [];
  const instances = [];

  const factory = (name) => {
    const emitter = new EventEmitter();
    emitter.name = name;
    emitter.qualifiedName = `bull:${name}`;
    emitter.keys = {
      wait: `bull:${name}:wait`,
      active: `bull:${name}:active`,
      paused: `bull:${name}:paused`,
      meta: `bull:${name}:meta`,
      events: `bull:${name}:events`,
      stalled: `bull:${name}:stalled`,
      delayed: `bull:${name}:delayed`,
      prioritized: `bull:${name}:prioritized`,
      limiter: `bull:${name}:limiter`,
      pc: `bull:${name}:pc`,
      marker: `bull:${name}:marker`,
      completed: `bull:${name}:completed`,
      failed: `bull:${name}:failed`,
    };
    emitter.toKey = (t) => `bull:${name}:${t}`;
    emitter.minimumBlockTimeout = 0.001;
    emitter.maximumBlockTimeout = 0.05;
    emitter.closing = false;
    emitter.waitUntilReady = async () => {};
    emitter.moveStalledJobsToWait = async () => [];
    emitter.extendLocks = async () => [];
    emitter.disconnectBlocking = async () => {};
    emitter.reconnectBlocking = async () => {};
    emitter.waitForJob = async () => {
      const now = Date.now();
      for (let i = delayed.length - 1; i >= 0; i -= 1) {
        if (delayed[i].runAt <= now) {
          const [item] = delayed.splice(i, 1);
          jobsQueue.push(item.jobData);
        }
      }
      await new Promise((r) => setTimeout(r, 15));
      return 0;
    };
    emitter.moveToActive = async (token) => {
      const now = Date.now();
      for (let i = delayed.length - 1; i >= 0; i -= 1) {
        if (delayed[i].runAt <= now) {
          const [item] = delayed.splice(i, 1);
          jobsQueue.push(item.jobData);
        }
      }
      const next = jobsQueue.shift();
      if (!next) return [null, null, 0, 0];
      const normalizedNext = {
        ...next,
        opts: typeof next.opts === "string" ? JSON.parse(next.opts || "{}") : (next.opts || {}),
      };
      active.add(normalizedNext.id);
      byId.set(normalizedNext.id, normalizedNext);
      locks.set(normalizedNext.id, token);
      return [normalizedNext, normalizedNext.id, 0, 0];
    };
    emitter.moveToCompleted = async (job, val, shouldRemove, token, fetchNext) => {
      const { RedisQueueBackend } = require("bullmq/dist/cjs/classes/redis-queue-backend");
      const fakeSelf = {
        queue: { keys: emitter.keys, opts: emitter._workerOpts || {}, closing: false, toKey: emitter.toKey },
        moveToFinishedKeys: new Array(14),
        getKeepJobs: RedisQueueBackend.prototype.getKeepJobs,
      };
      const args = RedisQueueBackend.prototype.moveToFinishedArgs.call(
        fakeSelf,
        job,
        JSON.stringify(val ?? null),
        "returnvalue",
        shouldRemove,
        "completed",
        token,
        Date.now(),
        fetchNext,
      );
      const packedOpts = unpackr.unpack(args[21]);
      if (onMoveToFinished) onMoveToFinished({ job, target: "completed", packedOpts, args });

      // Simulate moveToFinished-14.lua exact order:
      // 1) removeLock runs BEFORE opts['keepJobs']['count'] and mutates Redis!
      if (locks.get(job.id) !== token) {
        throw new Error(`Missing lock for job ${job.id}. moveToFinished`);
      }
      locks.delete(job.id);
      if (typeof packedOpts.keepJobs !== "object" || packedOpts.keepJobs === null) {
        throw new Error(
          `ERR Error running script: @user_script:920: attempt to index a non-table object(${typeof packedOpts.keepJobs}) with key 'count'`,
        );
      }
      active.delete(job.id);
      completed.push({ id: job.id, keepJobs: packedOpts.keepJobs });
      return { result: fetchNext ? [null, null, 0, 0] : undefined, finishedOn: Date.now() };
    };
    emitter.moveToFailed = async (job, failedReason, shouldRemove, token, fetchNext) => {
      const { RedisQueueBackend } = require("bullmq/dist/cjs/classes/redis-queue-backend");
      const fakeSelf = {
        queue: { keys: emitter.keys, opts: emitter._workerOpts || {}, closing: false, toKey: emitter.toKey },
        moveToFinishedKeys: new Array(14),
        getKeepJobs: RedisQueueBackend.prototype.getKeepJobs,
      };
      const args = RedisQueueBackend.prototype.moveToFinishedArgs.call(
        fakeSelf,
        job,
        failedReason,
        "failedReason",
        shouldRemove,
        "failed",
        token,
        Date.now(),
        fetchNext,
      );
      const packedOpts = unpackr.unpack(args[21]);
      if (onMoveToFinished) onMoveToFinished({ job, target: "failed", packedOpts, args });
      if (locks.get(job.id) !== token) {
        throw new Error(`Missing lock for job ${job.id}. moveToFinished`);
      }
      locks.delete(job.id);
      if (typeof packedOpts.keepJobs !== "object" || packedOpts.keepJobs === null) {
        throw new Error(
          `ERR Error running script: @user_script:920: attempt to index a non-table object(${typeof packedOpts.keepJobs}) with key 'count'`,
        );
      }
      active.delete(job.id);
      failed.push({ id: job.id, keepJobs: packedOpts.keepJobs, failedReason });
      return { result: fetchNext ? [null, null, 0, 0] : undefined, finishedOn: Date.now() };
    };
    emitter.moveToDelayed = async (jobId, now, delayMs, token) => {
      if (onMoveToDelayed) onMoveToDelayed({ jobId, delayMs, token, hasLock: locks.get(jobId) === token });
      if (locks.get(jobId) !== token) {
        throw new Error(`Missing lock for job ${jobId}. moveToDelayed`);
      }
      locks.delete(jobId);
      active.delete(jobId);
      const jobData = byId.get(jobId) || {
        id: jobId,
        name: "score",
        data: JSON.stringify({ jobId: Number(jobId) || 101 }),
        opts: { attempts: 3, backoff: { type: "exponential", delay: delayMs } },
        attemptsMade: 0,
      };
      jobData.attemptsMade = (jobData.attemptsMade || 0) + 1;
      delayed.push({ jobData, runAt: now + delayMs });
      return undefined;
    };
    emitter.close = async () => {
      emitter.closing = true;
    };
    instances.push(emitter);
    return emitter;
  };

  const attachWorkerOpts = (worker) => {
    for (const inst of instances) {
      if (!inst._workerOpts) inst._workerOpts = worker.opts;
    }
  };

  return { factory, attachWorkerOpts, locks, active, delayed, completed, failed };
}

test("BullMQ KeepJobs regression: reproduces @user_script:920 boolean bug and verifies all workers use valid KeepJobs objects", async () => {
  // 1. Normalization helper & all production worker configs never emit boolean KeepJobs
  assert.deepEqual(normalizeKeepJobsOption(true), { count: 0 });
  assert.deepEqual(normalizeKeepJobsOption(false), { count: -1 });
  assert.deepEqual(normalizeKeepJobsOption(25), { count: 25 });
  assert.deepEqual(normalizeKeepJobsOption({ age: 3600, count: 50 }), { age: 3600, count: 50 });
  assert.deepEqual(buildWorkerRetentionOptions({ removeOnComplete: true, removeOnFail: false }), {
    removeOnComplete: { count: 0 },
    removeOnFail: { count: -1 },
  });

  const dummyConn = makeFakeRedisConn();
  dummyConn.options = {};
  dummyConn.defineCommand = () => {};
  dummyConn.info = async () => "redis_version:7.2.0\r\nmaxmemory_policy:noeviction\r\n";
  dummyConn.duplicate = () => dummyConn;
  const fakeDb = { query: async () => ({ rows: [] }) };

  const matchW = createMatchWorker({ connection: dummyConn, autorun: false, db: fakeDb });
  const ingestW = createIngestWorker({ connection: dummyConn, autorun: false, db: {} });
  const scrapeW = createScrapeWorker({ connection: dummyConn, autorun: false, db: {} });
  const analyticsW = createAnalyticsWorker({ connection: dummyConn, autorun: false, db: fakeDb });
  try {
    for (const w of [matchW, ingestW, scrapeW, analyticsW, applyWorker]) {
      assert.equal(typeof w.opts.removeOnComplete, "object", `${w.name} removeOnComplete must be KeepJobs object`);
      assert.notEqual(w.opts.removeOnComplete, null);
      assert.equal(typeof w.opts.removeOnComplete.count, "number");
      assert.equal(typeof w.opts.removeOnFail, "object", `${w.name} removeOnFail must be KeepJobs object`);
      assert.notEqual(w.opts.removeOnFail, null);
      assert.equal(typeof w.opts.removeOnFail.count, "number");
    }
  } finally {
    await Promise.allSettled([
      matchW.close(true),
      ingestW.close(true),
      scrapeW.close(true),
      analyticsW.close(true),
      applyWorker.close(true),
    ]);
  }

  // 2. Reproduce exact production failure when a Worker sets boolean removeOnComplete:true
  //    on a job whose job.opts lacks removeOnComplete, then verify fixed createMatchWorker succeeds!
  const legacyJobData = {
    id: "match-legacy-1",
    name: "score",
    data: JSON.stringify({ jobId: 42 }),
    opts: JSON.stringify({ attempts: 3, backoff: { type: "exponential", delay: 3000 } }),
  };

  const brokenSim = createLuaContractBackendFactory({ jobsQueue: [{ ...legacyJobData }] });
  const brokenWorker = new Worker(
    "match",
    async () => ({ status: "ok" }),
    {
      connection: dummyConn,
      autorun: false,
      removeOnComplete: true, // exact pre-fix bug
      removeOnFail: false,
    },
    brokenSim.factory,
  );
  brokenSim.attachWorkerOpts(brokenWorker);

  const brokenErrors = [];
  let brokenCompleted = 0;
  let brokenFailed = 0;
  brokenWorker.on("error", (err) => brokenErrors.push(err.message));
  brokenWorker.on("completed", () => { brokenCompleted += 1; });
  brokenWorker.on("failed", () => { brokenFailed += 1; });

  const brokenRun = brokenWorker.run().catch(() => {});
  await new Promise((r) => setTimeout(r, 120));
  await brokenWorker.close(true);
  await Promise.race([brokenRun, new Promise((r) => setTimeout(r, 200))]);

  assert.ok(
    brokenErrors.some((m) => m.includes("attempt to index a non-table object(boolean) with key 'count'")),
    `expected Lua boolean keepJobs error, got ${JSON.stringify(brokenErrors)}`,
  );
  assert.ok(
    brokenErrors.some((m) => m.includes("Missing lock for job match-legacy-1. moveToDelayed")),
    `expected cascading Missing lock moveToDelayed error, got ${JSON.stringify(brokenErrors)}`,
  );
  assert.equal(brokenCompleted, 0);
  assert.equal(brokenFailed, 0, "swallowed by BullMQ retryIfFailed(onlyEmitError:true)");

  // 3. Fixed createMatchWorker (using buildWorkerRetentionOptions) processes the exact same legacy job!
  const fixedSim = createLuaContractBackendFactory({ jobsQueue: [{ ...legacyJobData }] });

  const { setDefaultBackendFactory, getDefaultBackendFactory } = require("bullmq/dist/cjs/utils/create-backend");
  const prevBackend = getDefaultBackendFactory();
  setDefaultBackendFactory(fixedSim.factory);

  const dbWrites = [];
  const fixedDb = {
    query: async (sql, params = []) => {
      if (/SELECT \* FROM jobs WHERE id = \$1/i.test(sql)) {
        return {
          rows: [{
            id: 42,
            title: "Backend Engineer",
            description: "Build scalable Node.js PostgreSQL Redis services and APIs.",
            owner_user_id: null,
          }],
        };
      }
      if (/FROM user_profile/i.test(sql)) {
        return { rows: [{ id: 7, user_id: 2, resume_text: "Node.js PostgreSQL Redis", skills: ["node.js", "postgresql"] }] };
      }
      if (/SELECT description FROM jobs/i.test(sql)) {
        return { rows: [{ description: "Frontend React engineer role at another company." }] };
      }
      if (/INSERT INTO match_scores|UPDATE jobs SET status/i.test(sql)) {
        dbWrites.push({ sql, params });
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  let fixedWorker;
  try {
    fixedWorker = createMatchWorker({ connection: dummyConn, autorun: false, db: fixedDb });
    fixedSim.attachWorkerOpts(fixedWorker);

    const fixedErrors = [];
    let fixedCompleted = 0;
    fixedWorker.on("error", (err) => fixedErrors.push(err.message));
    fixedWorker.on("completed", () => { fixedCompleted += 1; });

    const fixedRun = fixedWorker.run().catch(() => {});
    for (let i = 0; i < 40 && fixedCompleted === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await fixedWorker.close(false);
    await Promise.race([fixedRun, new Promise((r) => setTimeout(r, 200))]);

    assert.deepEqual(fixedErrors, []);
    assert.equal(fixedCompleted, 1);
    assert.deepEqual(fixedSim.completed, [{ id: "match-legacy-1", keepJobs: { count: 0 } }]);
    assert.equal(fixedSim.locks.size, 0);
    assert.equal(fixedSim.active.size, 0);
    assert.ok(dbWrites.some((w) => /INSERT INTO match_scores/i.test(w.sql)));
    assert.ok(dbWrites.some((w) => /UPDATE jobs SET status/i.test(w.sql)));
  } finally {
    setDefaultBackendFactory(prevBackend);
    if (fixedWorker) await fixedWorker.close(true).catch(() => {});
  }
});

test("matchWorker retry/backoff and lock lifecycle: transient failure delays with intact lock, retry completes idempotently, exhausted failure persists", async () => {
  const { setDefaultBackendFactory, getDefaultBackendFactory } = require("bullmq/dist/cjs/utils/create-backend");
  const prevBackend = getDefaultBackendFactory();

  const dummyConn = makeFakeRedisConn();
  const retryJobData = {
    id: "match-retry-1",
    name: "score",
    data: JSON.stringify({ jobId: 501 }),
    opts: JSON.stringify({ attempts: 3, backoff: { type: "fixed", delay: 40 } }),
  };
  const exhaustJobData = {
    id: "match-exhaust-2",
    name: "score",
    data: JSON.stringify({ jobId: 502 }),
    opts: JSON.stringify({ attempts: 2, backoff: { type: "fixed", delay: 30 } }),
  };

  const delayedTrace = [];
  const sim = createLuaContractBackendFactory({
    jobsQueue: [retryJobData, exhaustJobData],
    onMoveToDelayed: (info) => delayedTrace.push(info),
  });
  setDefaultBackendFactory(sim.factory);

  let attempt501 = 0;
  let scoreUpserts501 = 0;
  const fakeDb = {
    query: async (sql, params = []) => {
      if (/SELECT \* FROM jobs WHERE id = \$1/i.test(sql)) {
        const id = Number(params[0]);
        if (id === 501) {
          attempt501 += 1;
          if (attempt501 === 1) {
            throw new Error("Simulated transient Postgres error");
          }
        }
        if (id === 502) {
          throw new Error("Persistent DB outage for job 502");
        }
        return {
          rows: [{
            id,
            title: "Platform Engineer",
            description: "Distributed systems with Redis, PostgreSQL, Node.js, and Docker.",
            owner_user_id: null,
          }],
        };
      }
      if (/FROM user_profile/i.test(sql)) {
        return { rows: [{ id: 1, user_id: 2, resume_text: "Node.js PostgreSQL Redis", skills: ["node.js"] }] };
      }
      if (/SELECT description FROM jobs/i.test(sql)) {
        return { rows: [] };
      }
      if (/INSERT INTO match_scores/i.test(sql)) {
        scoreUpserts501 += 1;
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  let worker;
  try {
    worker = createMatchWorker({ connection: dummyConn, concurrency: 1, autorun: false, db: fakeDb });
    sim.attachWorkerOpts(worker);

    const errors = [];
    const completed = [];
    const failed = [];
    worker.on("error", (err) => errors.push(err.message));
    worker.on("completed", (job) => completed.push(job.id));
    worker.on("failed", (job, err) => failed.push({ id: job.id, attemptsMade: job.attemptsMade, err: err.message }));

    const runP = worker.run().catch(() => {});
    for (let i = 0; i < 100 && (completed.length < 1 || failed.length < 3); i += 1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await worker.close(false);
    await Promise.race([runP, new Promise((r) => setTimeout(r, 200))]);

    assert.deepEqual(errors, []);
    assert.deepEqual(completed, ["match-retry-1"]);
    assert.equal(scoreUpserts501, 1);
    assert.ok(delayedTrace.length >= 2);
    assert.equal(delayedTrace.every((d) => d.hasLock === true), true, "every moveToDelayed must hold a valid lock");
    assert.deepEqual(sim.failed, [
      { id: "match-exhaust-2", keepJobs: { count: -1 }, failedReason: "Persistent DB outage for job 502" },
    ]);

    // Malformed payload -> immediate UnrecoverableError
    await assert.rejects(
      () => processMatchJob({ id: "bad-match", data: {} }, { db: fakeDb }),
      (err) => err.name === "UnrecoverableError",
    );
  } finally {
    setDefaultBackendFactory(prevBackend);
    if (worker) await worker.close(true).catch(() => {});
  }
});

test("Producer queue retention defaults: createQueue and ingestionService attach safe retention options", async () => {
  const conn = makeFakeRedisConn();
  const q = createQueue("match", conn);
  try {
    assert.deepEqual(q.defaultJobOptions, { removeOnComplete: true, removeOnFail: false });
  } finally {
    await q.close().catch(() => {});
  }

  const prismaPath = require.resolve("../../lib/prisma");
  const queuePath = require.resolve("../../queue");
  const sysPath = require.resolve("../../services/systemActivityService");
  const saved = {
    prisma: require.cache[prismaPath],
    queue: require.cache[queuePath],
    sys: require.cache[sysPath],
  };

  const addedMatchCalls = [];
  require.cache[prismaPath] = {
    id: prismaPath,
    filename: prismaPath,
    loaded: true,
    exports: {
      withDbRetry: async (fn) => fn(0),
      query: async (sql) => {
        if (/FROM job_sources/i.test(sql)) return { rows: [{ id: 1, scope: "global", name: "remotive" }] };
        if (/INSERT INTO companies/i.test(sql)) return { rows: [{ id: 5 }] };
        if (/INSERT INTO jobs/i.test(sql)) return { rows: [{ id: 88n }] };
        return { rows: [] };
      },
    },
  };
  require.cache[queuePath] = {
    id: queuePath,
    filename: queuePath,
    loaded: true,
    exports: {
      isQueueReady: () => true,
      matchQueue: {
        add: async (name, data, opts) => {
          addedMatchCalls.push({ name, data, opts });
          return { id: "m-1" };
        },
      },
    },
  };
  require.cache[sysPath] = { id: sysPath, filename: sysPath, loaded: true, exports: { logSystemActivity: async () => null } };
  for (const mod of ["../../services/dedupService", "../../services/ingestionService"]) {
    delete require.cache[require.resolve(mod)];
  }

  try {
    const { ingestJob } = require("../../services/ingestionService");
    await ingestJob({
      title: "Systems Engineer",
      company: "TrackTrail",
      description: "Design reliable queues, Node.js workers, and PostgreSQL pipelines.",
      sourceName: "remotive",
      sourceUrl: "https://remotive.com/jobs/88",
      externalJobId: "88",
      createdByRole: "ADMIN",
    });
    assert.equal(addedMatchCalls.length, 1);
    assert.equal(addedMatchCalls[0].opts.attempts, 3);
    assert.equal(addedMatchCalls[0].opts.removeOnComplete, true);
    assert.equal(addedMatchCalls[0].opts.removeOnFail, false);
  } finally {
    require.cache[prismaPath] = saved.prisma;
    require.cache[queuePath] = saved.queue;
    require.cache[sysPath] = saved.sys;
    for (const mod of ["../../services/dedupService", "../../services/ingestionService"]) {
      delete require.cache[require.resolve(mod)];
    }
  }
});

test("Batch worker accounting & shutdown: distinguishes graceful timeout, partial job failures, and BullMQ protocol errors", async () => {
  // 1. Graceful max_duration_reached: active job completes within shutdownGraceMs -> forcedShutdown=false, exitCode=0, status="partial"
  const hGrace = createInMemoryQueueHarness();
  hGrace.addJob("match", { jobId: 1 });
  hGrace.addJob("match", { jobId: 2 });
  const resGrace = await runBatchWorker(
    { queues: ["match"], maxJobs: 10, maxDurationMs: 500, shutdownGraceMs: 1_000, defaultConcurrency: 1 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => hGrace.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      workerFactories: {
        match: hGrace.createWorkerFactory("match", async () => {
          await new Promise((r) => setTimeout(r, 600));
        }),
      },
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );
  assert.equal(resGrace.exitCode, 0);
  assert.equal(resGrace.status, "partial");
  assert.equal(resGrace.stopReason, "max_duration_reached");
  assert.equal(resGrace.forcedShutdown, false);
  assert.equal(resGrace.completedJobs, 1);
  assert.equal(resGrace.unsettledJobs, 0);

  // 2. Partial failure (1 succeeded, 1 terminally failed) -> exitCode=1, status="partial_failure"
  const hPartial = createInMemoryQueueHarness();
  hPartial.addJob("match", { jobId: 10 }, { attempts: 1 });
  hPartial.addJob("match", { jobId: 11 }, { attempts: 1 });
  const resPartial = await runBatchWorker(
    { queues: ["match"], maxJobs: 10, maxDurationMs: 5_000, defaultConcurrency: 1 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => hPartial.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      workerFactories: {
        match: hPartial.createWorkerFactory("match", async (job) => {
          if (job.data.jobId === 11) throw new Error("Terminal scoring crash");
        }),
      },
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );
  assert.equal(resPartial.exitCode, 1);
  assert.equal(resPartial.status, "partial_failure");
  assert.equal(resPartial.completedJobs, 1);
  assert.equal(resPartial.terminalFailedJobs, 1);
  assert.equal(resPartial.perQueue.match.completed, 1);
  assert.equal(resPartial.perQueue.match.terminalFailed, 1);

  // 3. BullMQ internal protocol error (handleCompleted -> handleFailed throws without emitting completed/failed)
  //    Must NOT leak activeInFlight or spin until maxDurationMs; exits promptly with exitCode=1!
  const hProto = createInMemoryQueueHarness();
  hProto.addJob("scrape", { scrapeRunId: 1 });
  hProto.addJob("match", { jobId: 99 });

  const brokenSim = createLuaContractBackendFactory({
    jobsQueue: [{
      id: "match-99",
      name: "score",
      data: JSON.stringify({ jobId: 99 }),
      opts: JSON.stringify({ attempts: 3, backoff: { type: "exponential", delay: 3000 } }),
    }],
  });
  const dummyConn = makeFakeRedisConn();
  const brokenMatchWorker = new Worker(
    "match",
    async () => ({ ok: true }),
    { connection: dummyConn, autorun: false, removeOnComplete: true, removeOnFail: false },
    brokenSim.factory,
  );
  brokenSim.attachWorkerOpts(brokenMatchWorker);

  const startedAt = Date.now();
  const resProto = await runBatchWorker(
    { queues: ["scrape", "match"], maxJobs: 10, maxDurationMs: 15_000, shutdownGraceMs: 500 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => hProto.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      workerFactories: {
        scrape: hProto.createWorkerFactory("scrape", async () => {}),
        match: () => brokenMatchWorker,
      },
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );
  const elapsedMs = Date.now() - startedAt;

  assert.equal(resProto.exitCode, 1);
  assert.equal(resProto.status, "partial_failure");
  assert.equal(resProto.stopReason, "worker_protocol_error");
  assert.equal(resProto.forcedShutdown, false);
  assert.equal(resProto.completedJobs, 1);
  assert.ok(resProto.workerErrors >= 1);
  assert.equal(resProto.unsettledJobs, 1);
  assert.ok(elapsedMs < 4_000, `must exit promptly on protocol error instead of spinning until 15s deadline; took ${elapsedMs}ms`);
});

test("run_deleted_before_start & stale run safety: DB errors retry instead of abandoning, confirmed deleted runs clean up safely without touching valid runs", async () => {
  // 1. Transient DB failure on scrapeRun.findUnique must retry and propagate (NEVER log run_deleted_before_start)
  let lookupCalls = 0;
  const flakyDb = {
    withDbRetry: async (fn) => {
      try { return await fn(0); } catch { return fn(1); }
    },
    scrapeRun: {
      findUnique: async () => {
        lookupCalls += 1;
        const err = new Error("Can't reach database server");
        err.code = "P1001";
        throw err;
      },
    },
  };
  await assert.rejects(
    () =>
      processScrapeJob(
        { id: "scrape-run-55", attemptsMade: 0, opts: { attempts: 2 }, data: { scrapeRunId: 55, query: "node", sources: ["remotive"] } },
        { db: flakyDb, runDiscoveryFn: async () => { throw new Error("must not run discovery"); } },
      ),
    /Can't reach database server/,
  );
  assert.equal(lookupCalls, 2);

  // 2. Transient DB error succeeds on retry -> run executes normally
  let transientLookup = 0;
  const recoveringDb = {
    withDbRetry: async (fn) => {
      try { return await fn(0); } catch { return fn(1); }
    },
    scrapeRun: {
      findUnique: async () => {
        transientLookup += 1;
        if (transientLookup === 1) throw new Error("ECONNRESET");
        return { id: 56, status: "queued", startedAt: null };
      },
      updateMany: async () => ({ count: 1 }),
    },
  };
  const okRun = await processScrapeJob(
    { id: "scrape-run-56", attemptsMade: 0, opts: { attempts: 2 }, data: { scrapeRunId: 56, query: "node", sources: ["remotive"] } },
    { db: recoveringDb, runDiscoveryFn: async () => ({ status: "succeeded", results: {} }) },
  );
  assert.equal(okRun.status, "succeeded");
  assert.equal(transientLookup, 2);

  // 3. Confirmed deleted run -> returns abandoned, and reconcileStaleQueuedScrapeJobs removes stale jobs while keeping active/live runs
  const h = createInMemoryQueueHarness();
  const staleDeletedJob = h.addJob("scrape", { scrapeRunId: 1 }, { jobId: "scrape-run-1" });
  const staleFinalJob = h.addJob("scrape", { scrapeRunId: 2 }, { jobId: "scrape-run-2" });
  const validQueuedJob = h.addJob("scrape", { scrapeRunId: 3 }, { jobId: "scrape-run-3" });
  const activeDeletedJob = h.addJob("scrape", { scrapeRunId: 4 }, { jobId: "scrape-run-4" });
  // Move job 4 into active to prove active jobs are never removed by stale queue reconciliation
  const bucket = h.getBucket("scrape");
  bucket.wait.splice(bucket.wait.indexOf(activeDeletedJob), 1);
  bucket.active.push(activeDeletedJob);

  const removedIds = [];
  const makeInspectableQueue = () => {
    const base = h.createQueueClient("scrape");
    const wrapJob = (j) => ({
      ...j,
      getState: async () => {
        if (bucket.wait.includes(j)) return "waiting";
        if (bucket.delayed.includes(j)) return "delayed";
        if (bucket.active.includes(j)) return "active";
        return "unknown";
      },
      remove: async () => {
        removedIds.push(j.id);
        for (const list of [bucket.wait, bucket.delayed]) {
          const i = list.indexOf(j);
          if (i !== -1) list.splice(i, 1);
        }
      },
    });
    return {
      ...base,
      getJobs: async (types) => {
        const list = [];
        if (types.includes("wait")) list.push(...bucket.wait);
        if (types.includes("delayed")) list.push(...bucket.delayed);
        return list.map(wrapJob);
      },
    };
  };

  const runsInDb = [
    { id: 2, status: "succeeded" },
    { id: 3, status: "queued" },
  ];
  const reconDb = {
    scrapeRun: {
      findMany: async ({ where }) => runsInDb.filter((r) => where.id.in.includes(r.id)),
      findUnique: async ({ where }) => runsInDb.find((r) => r.id === where.id) || null,
    },
  };

  // DB error during reconciliation must remove NOTHING
  const failingReconDb = {
    scrapeRun: {
      findMany: async () => { throw new Error("DB unavailable"); },
    },
  };
  const failedRecon = await reconcileStaleQueuedScrapeJobs({ db: failingReconDb, scrapeQueue: makeInspectableQueue() });
  assert.equal(failedRecon.removed, 0);
  assert.equal(bucket.wait.length, 3);

  const recon = await reconcileStaleQueuedScrapeJobs({ db: reconDb, scrapeQueue: makeInspectableQueue() });
  assert.equal(recon.removed, 2);
  assert.deepEqual(removedIds, [staleDeletedJob.id, staleFinalJob.id]);
  assert.deepEqual(bucket.wait.map((j) => j.id), [validQueuedJob.id]);
  assert.deepEqual(bucket.active.map((j) => j.id), [activeDeletedJob.id]);

  // 4. Abandoned runs in batchWorker are tracked in abandonedJobs (separate from completedJobs)
  const hAbandoned = createInMemoryQueueHarness();
  hAbandoned.addJob("scrape", { scrapeRunId: 991 });
  hAbandoned.addJob("scrape", { scrapeRunId: 992 });
  const resAb = await runBatchWorker(
    { queues: ["scrape"], maxJobs: 1, maxDurationMs: 5_000, scrapeConcurrency: 1 },
    {
      createRedisConnFn: makeFakeRedisConn,
      createQueueFn: (name) => hAbandoned.createQueueClient(name),
      closeQueuesFn: async () => {},
      connectDbFn: async () => {},
      seedSourcesFn: async () => {},
      disconnectDbFn: async () => {},
      hasBrowserFn: () => true,
      workerFactories: {
        scrape: hAbandoned.createWorkerFactory("scrape", async (job) => {
          if (job.data.scrapeRunId === 991) return { status: "abandoned", skipped: true, reason: "run_deleted" };
          return { status: "succeeded" };
        }),
      },
      sharedQueueConn: null,
      registerSignals: false,
      db: {},
    },
  );
  assert.equal(resAb.exitCode, 0);
  assert.equal(resAb.abandonedJobs, 1);
  assert.equal(resAb.completedJobs, 1, "1 real job still processed within maxJobs=1 budget despite 1 abandoned stale run");
});

// ---------------------------------------------------------------------------
// 8. Optional real-Redis BullMQ integration test (skipped unless TEST_REDIS_URL is set)
// ---------------------------------------------------------------------------
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
test(
  "Real Redis integration: batch worker processes queued scrape/match jobs and exits cleanly",
  { skip: !TEST_REDIS_URL && "set TEST_REDIS_URL to run real-Redis BullMQ batch tests" },
  async () => {
    const IORedis = require("ioredis");
    const { Queue } = require("bullmq");
    const conn = new IORedis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    const q = new Queue("match", { connection: conn });
    try {
      await q.obliterate({ force: true });
      await q.add("score", { jobId: -999999 }); // nonexistent job -> cleanly skipped by matchWorker
      const res = await runBatchWorker(
        { queues: ["match"], maxJobs: 5, maxDurationMs: 10_000 },
        {
          createRedisConnFn: (opts) => new IORedis(TEST_REDIS_URL, { maxRetriesPerRequest: null, ...opts }),
          connectDbFn: async () => {},
          seedSourcesFn: async () => {},
          disconnectDbFn: async () => {},
          sharedQueueConn: null,
          registerSignals: false,
          db: {
            query: async () => ({ rows: [] }),
          },
        },
      );
      assert.equal(res.exitCode, 0);
      assert.equal(res.claimedJobs, 1);
    } finally {
      await q.close();
      await conn.quit();
    }
  },
);
