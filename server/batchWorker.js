// Bounded batch worker entrypoint for scheduled or manual execution (e.g. GitHub Actions).
// Reuses the existing BullMQ job processors (`scrape`, `ingest`, `match`, `analytics`)
// while bounding job count and execution time, recovering stalled jobs, and exiting cleanly.
//
// IMPORTANT: Keep top-level imports free of `./lib/prisma` and `./workers/*` so
// `node batchWorker.js --check-only` succeeds on a clean checkout before `prisma generate`.
const fs = require("fs");
const {
  createRedisConnection,
  createQueue,
  closeQueues,
  isTlsRedisUrl,
  resolveRedisUrl,
} = require("./queue/redisConfig");
const { logEvent, redactSecrets } = require("./utils/structuredLog");

const DEFAULT_BATCH_QUEUES = ["scrape", "ingest", "match", "analytics"];
const ALL_SUPPORTED_QUEUES = new Set(["scrape", "ingest", "match", "analytics", "apply"]);

const delay = (ms) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (t.unref) t.unref();
  });

function safeErrorMessage(err, sanitizeDbErrorFn = null) {
  if (!err) return "Unknown error";
  if (typeof sanitizeDbErrorFn === "function") {
    return sanitizeDbErrorFn(err).message;
  }
  return redactSecrets(err?.message || String(err))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

function clampInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function parseArgValue(argv, flagName) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === flagName && i + 1 < argv.length) {
      return argv[i + 1];
    }
    if (arg.startsWith(`${flagName}=`)) {
      return arg.slice(flagName.length + 1);
    }
  }
  return undefined;
}

function isLoopbackHost(host) {
  if (!host) return true;
  const clean = String(host).trim().toLowerCase().replace(/^\[|\]$/g, "");
  return ["localhost", "127.0.0.1", "::1", "postgres", "redis"].includes(clean);
}

function extractUrlHost(rawUrl) {
  if (!rawUrl || !String(rawUrl).trim()) return "";
  try {
    return new URL(String(rawUrl).trim()).hostname || "";
  } catch {
    return "";
  }
}

function assertSafeBatchEnvironment({
  env = process.env,
  argv = [],
  checkOnly = false,
} = {}) {
  const isCiOrTest =
    env.GITHUB_ACTIONS === "true" ||
    Boolean(env.NODE_TEST_CONTEXT) ||
    env.NODE_ENV === "test";
  const allowRemote =
    argv.includes("--allow-remote") ||
    String(env.BATCH_ALLOW_REMOTE || "").toLowerCase() === "true";

  if (isCiOrTest || allowRemote) {
    return { safe: true };
  }

  const dbUrl = env.DATABASE_URL || "";
  const redisUrl = resolveRedisUrl(env);
  const dbHost = extractUrlHost(dbUrl);
  const redisHost = extractUrlHost(redisUrl);
  const usesRemoteDb = Boolean(dbHost && !isLoopbackHost(dbHost));
  const usesRemoteRedis = Boolean(
    (redisHost && !isLoopbackHost(redisHost)) || isTlsRedisUrl(redisUrl, env),
  );

  if (usesRemoteDb || usesRemoteRedis || (env.NODE_ENV === "production" && !checkOnly)) {
    throw new Error(
      "Refusing local batchWorker execution against non-local/production target without GITHUB_ACTIONS=true, --allow-remote, or BATCH_ALLOW_REMOTE=true.",
    );
  }

  return { safe: true };
}

function parseBatchConfig(argv = process.argv.slice(2), env = process.env) {
  const checkOnly =
    argv.includes("--check-only") ||
    String(env.BATCH_CHECK_ONLY || "").toLowerCase() === "true";
  const allowApply =
    argv.includes("--allow-apply") ||
    String(env.BATCH_ALLOW_APPLY || "").toLowerCase() === "true";
  const allowRemote =
    argv.includes("--allow-remote") ||
    String(env.BATCH_ALLOW_REMOTE || "").toLowerCase() === "true";

  const rawQueues = parseArgValue(argv, "--queues") ?? env.BATCH_QUEUES;
  const requestedQueues = rawQueues
    ? String(rawQueues)
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : [...DEFAULT_BATCH_QUEUES];

  const uniqueQueues = [...new Set(requestedQueues)];
  const invalidQueues = uniqueQueues.filter((q) => !ALL_SUPPORTED_QUEUES.has(q));
  if (invalidQueues.length > 0) {
    throw new Error(`Unsupported batch queue(s): ${invalidQueues.join(", ")}`);
  }

  const queues = uniqueQueues.filter((q) => {
    if (q === "apply" && !allowApply) {
      logEvent("warn", "batchWorker", "excluded_apply_queue", {
        reason: "apply worker requires persistent local browser session and open review pages",
      });
      return false;
    }
    return true;
  });

  if (queues.length === 0) {
    throw new Error("No valid queues configured for batch worker.");
  }

  const maxJobs = clampInt(
    parseArgValue(argv, "--max-jobs") ?? env.BATCH_MAX_JOBS,
    25,
    1,
    500,
  );
  const maxDurationMs = clampInt(
    parseArgValue(argv, "--max-duration-ms") ?? env.BATCH_MAX_DURATION_MS,
    480_000,
    500,
    1_800_000,
  );
  const scrapeConcurrency = clampInt(env.BATCH_SCRAPE_CONCURRENCY, 1, 1, 5);
  const defaultConcurrency = clampInt(env.BATCH_CONCURRENCY, 2, 1, 10);
  const stalledIntervalMs = clampInt(env.BATCH_STALLED_INTERVAL_MS, 10_000, 1_000, 60_000);
  const lockDurationMs = clampInt(env.BATCH_LOCK_DURATION_MS, 60_000, 5_000, 300_000);
  const retryWaitWindowMs = clampInt(env.BATCH_RETRY_WAIT_MS, 15_000, 0, 60_000);
  const shutdownGraceMs = clampInt(env.BATCH_SHUTDOWN_GRACE_MS, 15_000, 100, 60_000);
  const orphanStaleMs = clampInt(env.BATCH_ORPHAN_STALE_MS, 1_800_000, 60_000, 86_400_000);
  const orphanQueuedStaleMs = clampInt(
    env.BATCH_ORPHAN_QUEUED_STALE_MS,
    Math.min(orphanStaleMs, 300_000),
    30_000,
    86_400_000,
  );
  const maxStalledCount = clampInt(env.BATCH_MAX_STALLED_COUNT, 2, 1, 5);
  const failOnJobFailure = String(env.BATCH_FAIL_ON_JOB_FAILURE ?? "true").toLowerCase() !== "false";

  return {
    checkOnly,
    allowApply,
    allowRemote,
    queues,
    maxJobs,
    maxDurationMs,
    scrapeConcurrency,
    defaultConcurrency,
    stalledIntervalMs,
    lockDurationMs,
    maxStalledCount,
    retryWaitWindowMs,
    shutdownGraceMs,
    orphanStaleMs,
    orphanQueuedStaleMs,
    failOnJobFailure,
  };
}

function defaultHasPlaywrightBrowser() {
  try {
    const { chromium } = require("playwright");
    const executable =
      chromium && typeof chromium.executablePath === "function"
        ? chromium.executablePath()
        : "";
    return Boolean(executable && fs.existsSync(executable));
  } catch {
    return false;
  }
}

async function waitForRedisReady(client, timeoutMs = 15_000) {
  if (!client) throw new Error("Redis client is required");
  if (client.status === "ready") return client;
  if (client.status === "end") {
    throw new Error("Redis connection is closed");
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let lastErr = null;

    const cleanup = () => {
      clearTimeout(timer);
      if (typeof client.off === "function") {
        client.off("ready", onReady);
        client.off("error", onError);
        client.off("end", onEnd);
      } else if (typeof client.removeListener === "function") {
        client.removeListener("ready", onReady);
        client.removeListener("error", onError);
        client.removeListener("end", onEnd);
      }
    };

    const finish = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(client);
    };

    const onReady = () => finish();
    const onError = (err) => {
      lastErr = err;
    };
    const onEnd = () => {
      finish(lastErr || new Error("Redis connection closed before becoming ready"));
    };

    const timer = setTimeout(() => {
      finish(lastErr || new Error(`Redis connection timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (timer.unref) timer.unref();

    client.on("ready", onReady);
    client.on("error", onError);
    client.on("end", onEnd);

    if (client.status === "wait" && typeof client.connect === "function") {
      client.connect().catch((err) => {
        lastErr = err;
      });
    }
  });
}

async function inspectQueueBacklog(queuesByName, { nowMs = Date.now(), retryCutoffMs = nowMs + 15_000 } = {}) {
  const perQueue = {};
  let totalImmediate = 0;
  let totalPendingWithinBatch = 0;
  let totalActive = 0;

  for (const [name, queue] of Object.entries(queuesByName)) {
    const counts = await queue.getJobCounts("wait", "active", "delayed", "prioritized", "paused");
    const waitCount = counts.wait || 0;
    const activeCount = counts.active || 0;
    const delayedCount = counts.delayed || 0;
    const prioritizedCount = counts.prioritized || 0;

    let dueDelayed = delayedCount;
    let shortDelayed = delayedCount;
    if (delayedCount > 0 && typeof queue.getDelayedCount === "function") {
      dueDelayed = await queue.getDelayedCount(nowMs + 1);
      shortDelayed = retryCutoffMs > nowMs ? await queue.getDelayedCount(retryCutoffMs) : dueDelayed;
    }

    const immediate = waitCount + activeCount + prioritizedCount + dueDelayed;
    const pendingWithinBatch = waitCount + activeCount + prioritizedCount + shortDelayed;

    perQueue[name] = {
      wait: waitCount,
      active: activeCount,
      delayed: delayedCount,
      dueDelayed,
      shortDelayed,
      prioritized: prioritizedCount,
      paused: counts.paused || 0,
      immediate,
      pendingWithinBatch,
    };

    totalImmediate += immediate;
    totalPendingWithinBatch += pendingWithinBatch;
    totalActive += activeCount;
  }

  return {
    perQueue,
    totalImmediate,
    totalPendingWithinBatch,
    totalActive,
    hasWork: totalPendingWithinBatch > 0,
    needsBrowser: Boolean(perQueue.scrape && perQueue.scrape.pendingWithinBatch > 0),
  };
}

async function reconcileOrphanedScrapeRuns({
  db = null,
  scrapeQueue = null,
  now = new Date(),
  staleThresholdMs = 1_800_000,
  queuedStaleThresholdMs = Math.min(staleThresholdMs, 300_000),
} = {}) {
  const database = db || require("./lib/prisma");
  if (!database?.scrapeRun?.findMany || !database?.scrapeRun?.updateMany) {
    return { checked: 0, reconciled: 0 };
  }

  const runningCutoff = new Date(now.getTime() - staleThresholdMs);
  const queuedCutoff = new Date(now.getTime() - queuedStaleThresholdMs);

  const candidates = await database.scrapeRun
    .findMany({
      where: {
        OR: [
          { status: { in: ["running", "retry_pending"] }, startedAt: { lt: runningCutoff } },
          { status: { in: ["running", "retry_pending"] }, startedAt: null, createdAt: { lt: runningCutoff } },
          { status: "queued", createdAt: { lt: queuedCutoff } },
        ],
      },
      select: { id: true, status: true, bullJobId: true },
      take: 50,
    })
    .catch(() => []);

  let reconciled = 0;
  for (const run of candidates) {
    let stillInQueue = false;
    if (scrapeQueue && typeof scrapeQueue.getJob === "function") {
      const candidateJobId = run.bullJobId || `scrape-run-${run.id}`;
      try {
        const job = await scrapeQueue.getJob(candidateJobId);
        if (job && typeof job.getState === "function") {
          const state = await job.getState();
          if (["waiting", "active", "delayed", "prioritized", "waiting-children"].includes(state)) {
            stillInQueue = true;
          }
        }
      } catch {
        // If queue lookup fails, avoid falsely marking an active job failed.
        stillInQueue = true;
      }
    }

    if (stillInQueue) continue;

    const isQueuedOrphan = run.status === "queued";
    const errorCategory = isQueuedOrphan ? "queue_job_lost" : "worker_interrupted";
    const message = isQueuedOrphan
      ? "Discovery job was missing from queue before execution and must be re-triggered."
      : "Discovery run was interrupted before completion and no active queue job remains.";

    const updated = await database.scrapeRun
      .updateMany({
        where: {
          id: run.id,
          status: { in: [run.status] },
        },
        data: {
          status: "failed",
          finishedAt: now,
          results: {
            error: {
              status: "error",
              errorCategory,
              message,
              found: 0,
              ingested: 0,
              discoveredCount: 0,
              importedCount: 0,
            },
          },
        },
      })
      .catch(() => ({ count: 0 }));

    if ((updated?.count || 0) > 0) {
      reconciled += 1;
      logEvent("warn", "batchWorker", "reconciled_orphaned_run", {
        runId: run.id,
        previousStatus: run.status,
        errorCategory,
      });
    }
  }

  return { checked: candidates.length, reconciled };
}

const TERMINAL_RUN_STATUSES = new Set(["succeeded", "partial", "blocked", "failed"]);
const REMOVABLE_QUEUED_STATES = new Set(["waiting", "delayed", "prioritized"]);

/**
 * Cleans up queued/delayed BullMQ `scrape` jobs whose ScrapeRun record was
 * deleted or already finalized in Postgres, without ever touching active jobs
 * or assuming deletion on DB query errors.
 */
async function reconcileStaleQueuedScrapeJobs({
  db = null,
  scrapeQueue = null,
  maxInspect = 100,
} = {}) {
  const database = db || require("./lib/prisma");
  if (
    !scrapeQueue ||
    typeof scrapeQueue.getJobs !== "function" ||
    !database?.scrapeRun?.findMany
  ) {
    return { checked: 0, removed: 0 };
  }

  let queuedJobs = [];
  try {
    queuedJobs = await scrapeQueue.getJobs(["wait", "delayed", "prioritized"], 0, maxInspect - 1);
  } catch {
    return { checked: 0, removed: 0 };
  }
  if (!Array.isArray(queuedJobs) || queuedJobs.length === 0) {
    return { checked: 0, removed: 0 };
  }

  const runIds = [
    ...new Set(
      queuedJobs
        .map((j) => Number(j?.data?.scrapeRunId))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  ];
  if (runIds.length === 0) {
    return { checked: queuedJobs.length, removed: 0 };
  }

  let existingRows;
  try {
    const queryRuns = () =>
      database.scrapeRun.findMany({
        where: { id: { in: runIds } },
        select: { id: true, status: true },
      });
    existingRows =
      typeof database.withDbRetry === "function"
        ? await database.withDbRetry(queryRuns, { maxRetries: 1, operation: "reconcile_stale_queued_runs" })
        : await queryRuns();
  } catch {
    // Never remove jobs if DB verification failed.
    return { checked: queuedJobs.length, removed: 0 };
  }

  const byId = new Map((existingRows || []).map((r) => [Number(r.id), r]));
  let removed = 0;

  for (const job of queuedJobs) {
    const runId = Number(job?.data?.scrapeRunId);
    if (!Number.isInteger(runId) || runId <= 0) continue;

    let run = byId.get(runId) || null;
    if (!run && typeof database.scrapeRun.findUnique === "function") {
      try {
        run = await database.scrapeRun.findUnique({
          where: { id: runId },
          select: { id: true, status: true },
        });
      } catch {
        // Skip removal if individual confirmation fails.
        continue;
      }
    }

    const reason = !run
      ? "run_deleted"
      : TERMINAL_RUN_STATUSES.has(run.status)
        ? `run_already_${run.status}`
        : null;
    if (!reason) continue;

    try {
      const state = typeof job.getState === "function" ? await job.getState() : null;
      if (state && !REMOVABLE_QUEUED_STATES.has(state)) continue;
      if (typeof job.remove === "function") {
        await job.remove();
        removed += 1;
        logEvent("warn", "batchWorker", "stale_scrape_job_removed", {
          jobId: job.id || null,
          runId,
          state: state || "unknown",
          reason,
        });
      }
    } catch {
      // Ignore if job transitioned to active concurrently; scrapeWorker handles it safely.
    }
  }

  return { checked: queuedJobs.length, removed };
}

function buildDefaultWorkerFactories() {
  return {
    scrape: (opts) => require("./workers/scrapeWorker").createScrapeWorker(opts),
    ingest: (opts) => require("./workers/ingestWorker").createIngestWorker(opts),
    match: (opts) => require("./workers/matchWorker").createMatchWorker(opts),
    analytics: (opts) => require("./workers/analyticsWorker").createAnalyticsWorker(opts),
    apply: () => require("./workers/applyWorker"),
  };
}

function writeGitHubOutputs(filePath, outputs) {
  if (!filePath) return;
  try {
    const lines = Object.entries(outputs).map(([k, v]) => `${k}=${String(v)}`);
    fs.appendFileSync(filePath, `${lines.join("\n")}\n`, "utf8");
  } catch (err) {
    logEvent("warn", "batchWorker", "github_output_write_failed", {
      error: safeErrorMessage(err),
    });
  }
}

/**
 * Safely shuts down a stage worker under BullMQ 6.7.13 semantics:
 * `Worker.close(false)` memoizes `this.closing` immediately, so calling `close(true)`
 * afterwards would return the same pending promise instead of forcing close.
 * Therefore we pause first, wait up to `shutdownGraceMs` for active jobs to finish,
 * call `close(false)` ONLY once idle, and otherwise call `cancelAllJobs` + `close(true)`
 * as the first and only `close` call on hung workers.
 */
async function shutdownStageWorker({
  worker,
  getActiveCount = () => 0,
  waitForIdle = null,
  runPromise = Promise.resolve(),
  shutdownGraceMs = 15_000,
}) {
  if (!worker) return { forcedClose: false };

  if (typeof worker.pause === "function") {
    await Promise.race([
      worker.pause(true).catch(() => {}),
      delay(1_000),
    ]);
  }

  let timedOut = false;
  if (getActiveCount() > 0) {
    if (typeof waitForIdle === "function") {
      const settled = await waitForIdle(shutdownGraceMs);
      timedOut = !settled && getActiveCount() > 0;
    } else {
      await delay(shutdownGraceMs);
      timedOut = getActiveCount() > 0;
    }
  }

  if (!timedOut && getActiveCount() === 0) {
    if (typeof worker.flushPendingUpdates === "function") {
      await Promise.race([worker.flushPendingUpdates(3_000).catch(() => {}), delay(3_000)]);
    }
    if (typeof worker.close === "function") {
      const closeRes = await Promise.race([
        worker.close(false).then(() => "closed").catch(() => "closed"),
        delay(3_000).then(() => "close_timeout"),
      ]);
      if (closeRes === "close_timeout") {
        timedOut = true;
      }
    }
    await Promise.race([runPromise, delay(1_500)]);
    return { forcedClose: timedOut };
  }

  logEvent("warn", "batchWorker", "graceful_close_timeout", {
    shutdownGraceMs,
    activeInFlight: getActiveCount(),
  });

  if (typeof worker.cancelAllJobs === "function") {
    try {
      worker.cancelAllJobs("batch_shutdown_timeout");
    } catch {
      // Ignore cancellation errors if lock manager already stopped.
    }
  }

  if (typeof worker.flushPendingUpdates === "function") {
    await Promise.race([worker.flushPendingUpdates(1_500).catch(() => {}), delay(1_500)]);
  }

  if (typeof worker.close === "function") {
    await Promise.race([
      worker.close(true).catch(() => {}),
      delay(2_500),
    ]);
  }

  await Promise.race([runPromise, delay(1_000)]);
  return { forcedClose: true };
}

async function closeWorkersWithGrace(workers, shutdownGraceMs) {
  if (!workers.length) return;
  for (const w of workers) {
    await shutdownStageWorker({
      worker: w,
      getActiveCount: () => 0,
      shutdownGraceMs,
    });
  }
}

async function runBatchWorker(rawConfig = {}, deps = {}) {
  const startedAt = Date.now();
  const config = {
    ...parseBatchConfig([], process.env),
    ...rawConfig,
  };

  let prismaMod = deps.db || null;
  const getDb = () => {
    if (!prismaMod) {
      prismaMod = require("./lib/prisma");
    }
    return prismaMod;
  };

  const connectDbFn =
    deps.connectDbFn ||
    (() => getDb().connectWithRetry({ maxRetries: 3, baseDelayMs: 750 }));
  const seedSourcesFn =
    deps.seedSourcesFn ||
    (() => {
      const { seedJobSources } = require("./services/seedSources");
      const { withDbRetry } = getDb();
      return withDbRetry(() => seedJobSources(), {
        maxRetries: 2,
        operation: "batch_worker_seed_sources",
      });
    });
  const disconnectDbFn =
    deps.disconnectDbFn ||
    (() => {
      if (!prismaMod && !deps.db) return Promise.resolve();
      const db = getDb();
      return typeof db.disconnectPrisma === "function"
        ? db.disconnectPrisma(db)
        : Promise.resolve();
    });

  const createRedisConnFn = deps.createRedisConnFn || createRedisConnection;
  const createQueueFn = deps.createQueueFn || createQueue;
  const closeQueuesFn = deps.closeQueuesFn || closeQueues;
  const workerFactories = { ...buildDefaultWorkerFactories(), ...(deps.workerFactories || {}) };
  const registerSignals = deps.registerSignals ?? true;
  const hasCustomScrapeFactory = Boolean(deps.workerFactories && deps.workerFactories.scrape);

  const redisUrl = resolveRedisUrl(process.env);
  logEvent("info", "batchWorker", "batch_start", {
    checkOnly: config.checkOnly,
    queues: config.queues,
    maxJobs: config.maxJobs,
    maxDurationMs: config.maxDurationMs,
    redisTls: isTlsRedisUrl(redisUrl, process.env),
  });

  let workerConnection = null;
  let sharedQueueConn = deps.sharedQueueConn !== undefined ? deps.sharedQueueConn : null;
  const queuesByName = {};
  const activeStageEntries = [];
  let signalHandlers = [];
  let stopSignal = null;

  try {
    workerConnection = createRedisConnFn({
      enableOfflineQueue: true,
      lazyConnect: true,
    });
    await waitForRedisReady(workerConnection, Math.min(15_000, config.maxDurationMs));

    for (const qName of config.queues) {
      queuesByName[qName] = createQueueFn(qName, workerConnection);
    }

    const initialBacklog = await inspectQueueBacklog(queuesByName, {
      nowMs: Date.now(),
      retryCutoffMs: Date.now() + config.retryWaitWindowMs,
    });

    if (config.checkOnly) {
      let orphanPending = false;
      if (!initialBacklog.hasWork && deps.checkOrphansInPreflight) {
        await connectDbFn();
        const recon = await reconcileOrphanedScrapeRuns({
          db: getDb(),
          scrapeQueue: queuesByName.scrape || null,
          staleThresholdMs: config.orphanStaleMs,
          queuedStaleThresholdMs: config.orphanQueuedStaleMs,
        });
        orphanPending = recon.reconciled > 0;
      }

      const summary = {
        exitCode: 0,
        checkOnly: true,
        hasWork: initialBacklog.hasWork,
        needsBrowser: initialBacklog.needsBrowser,
        orphanReconciled: orphanPending,
        backlog: initialBacklog.perQueue,
        durationMs: Date.now() - startedAt,
      };
      writeGitHubOutputs(process.env.GITHUB_OUTPUT, {
        has_work: summary.hasWork,
        needs_browser: summary.needsBrowser,
        scrape_enabled: config.queues.includes("scrape"),
      });
      logEvent("info", "batchWorker", "preflight_complete", {
        hasWork: summary.hasWork,
        needsBrowser: summary.needsBrowser,
        totalPendingWithinBatch: initialBacklog.totalPendingWithinBatch,
        durationMs: summary.durationMs,
      });
      return summary;
    }

    const db = getDb();
    await connectDbFn();
    await seedSourcesFn();

    if (queuesByName.scrape) {
      await reconcileOrphanedScrapeRuns({
        db,
        scrapeQueue: queuesByName.scrape,
        staleThresholdMs: config.orphanStaleMs,
        queuedStaleThresholdMs: config.orphanQueuedStaleMs,
      });
      await reconcileStaleQueuedScrapeJobs({
        db,
        scrapeQueue: queuesByName.scrape,
      });
    }

    // Lazily ensure shared producer queue connection (used by ingestionService -> matchQueue.add)
    // is ready without opening an extra connection during --check-only.
    if (deps.sharedQueueConn === undefined) {
      sharedQueueConn = require("./queue").connection;
    }
    if (sharedQueueConn && sharedQueueConn.status !== "ready" && sharedQueueConn.status !== "end") {
      await waitForRedisReady(sharedQueueConn, 5_000).catch(() => {});
    }

    const backlog = await inspectQueueBacklog(queuesByName, {
      nowMs: Date.now(),
      retryCutoffMs: Date.now() + config.retryWaitWindowMs,
    });

    if (!backlog.hasWork) {
      const summary = {
        exitCode: 0,
        status: "empty",
        stopReason: "empty_queue",
        claimedJobs: 0,
        completedJobs: 0,
        abandonedJobs: 0,
        failedJobs: 0,
        terminalFailedJobs: 0,
        workerErrors: 0,
        unsettledJobs: 0,
        perQueue: {},
        durationMs: Date.now() - startedAt,
      };
      logEvent("info", "batchWorker", "batch_complete", summary);
      return summary;
    }

    const deadlineAt = startedAt + config.maxDurationMs;
    let claimedJobs = 0;
    let completedJobs = 0;
    let abandonedJobs = 0;
    let failedJobs = 0;
    let terminalFailedJobs = 0;
    let workerErrors = 0;
    let browserUnavailable = false;
    let forcedShutdown = false;
    let stopReason = "drained";
    let signalAborting = false;
    let currentWakeCoordinator = null;
    const perQueue = {};

    if (registerSignals) {
      for (const sig of ["SIGINT", "SIGTERM"]) {
        const handler = () => {
          stopSignal = sig;
          signalAborting = true;
          logEvent("warn", "batchWorker", "shutdown_signal", { signal: sig });
          Promise.allSettled(
            activeStageEntries.map((entry) =>
              typeof entry.worker?.pause === "function"
                ? entry.worker.pause(true).catch(() => {})
                : Promise.resolve(),
            ),
          ).finally(() => {
            if (typeof currentWakeCoordinator === "function") currentWakeCoordinator();
          });
        };
        process.on(sig, handler);
        signalHandlers.push([sig, handler]);
      }
    }

    // Drain queues sequentially (`scrape` -> `ingest` -> `match` -> `analytics`).
    for (const qName of config.queues) {
      if (forcedShutdown) break;
      if (stopSignal || signalAborting) {
        stopReason = `signal_${stopSignal || "SIGTERM"}`;
        break;
      }
      if (Date.now() >= deadlineAt) {
        stopReason = "max_duration_reached";
        break;
      }
      const effectiveClaimed = () => Math.max(0, claimedJobs - abandonedJobs);
      if (effectiveClaimed() >= config.maxJobs) {
        stopReason = "max_jobs_reached";
        break;
      }

      const queue = queuesByName[qName];
      const factory = workerFactories[qName];
      if (!queue || typeof factory !== "function") continue;

      const stageCheck = await inspectQueueBacklog(
        { [qName]: queue },
        { nowMs: Date.now(), retryCutoffMs: Math.min(deadlineAt, Date.now() + config.retryWaitWindowMs) },
      );
      if (!stageCheck.hasWork) continue;

      if (qName === "scrape" && (typeof deps.hasBrowserFn === "function" || !hasCustomScrapeFactory)) {
        const checkBrowser = deps.hasBrowserFn || defaultHasPlaywrightBrowser;
        if (!checkBrowser()) {
          browserUnavailable = true;
          stopReason = "browser_unavailable";
          logEvent("error", "batchWorker", "scrape_browser_unavailable", {
            queue: qName,
            pendingJobs: stageCheck.totalPendingWithinBatch,
            reason: "Playwright Chromium binary missing; refusing to claim scrape jobs",
          });
          continue;
        }
      }

      const baseConcurrency =
        qName === "scrape" || qName === "analytics"
          ? config.scrapeConcurrency
          : config.defaultConcurrency;
      const remainingBudget = Math.max(1, config.maxJobs - effectiveClaimed());
      const boundedConcurrency = Math.min(baseConcurrency, remainingBudget);

      let activeInFlight = 0;
      let limitPaused = false;
      let fatalWorkerProtocolError = false;
      let wakeResolver = null;
      const idleWaiters = new Set();
      const activeJobRefs = new WeakMap();
      const stageStats = {
        claimed: 0,
        completed: 0,
        abandoned: 0,
        failed: 0,
        terminalFailed: 0,
        workerErrors: 0,
        unsettled: 0,
        forcedClose: false,
      };
      perQueue[qName] = stageStats;

      const notifyIdleWaiters = () => {
        if (activeInFlight === 0 && idleWaiters.size > 0) {
          for (const resolve of [...idleWaiters]) {
            idleWaiters.delete(resolve);
            resolve(true);
          }
        }
      };

      const waitForIdle = (graceMs) => {
        if (activeInFlight === 0) return Promise.resolve(true);
        return new Promise((resolve) => {
          const onIdle = () => {
            clearTimeout(timer);
            idleWaiters.delete(onIdle);
            resolve(true);
          };
          const timer = setTimeout(() => {
            idleWaiters.delete(onIdle);
            resolve(activeInFlight === 0);
          }, graceMs);
          if (timer.unref) timer.unref();
          idleWaiters.add(onIdle);
        });
      };

      const wakeCoordinator = () => {
        if (wakeResolver) {
          const resolve = wakeResolver;
          wakeResolver = null;
          resolve();
        }
      };
      currentWakeCoordinator = wakeCoordinator;

      const worker = factory({
        connection: workerConnection,
        concurrency: boundedConcurrency,
        autorun: false,
        stalledInterval: config.stalledIntervalMs,
        lockDuration: config.lockDurationMs,
        maxStalledCount: config.maxStalledCount ?? 2,
        db,
      });

      const pauseStageWorker = async () => {
        if (limitPaused) return;
        limitPaused = true;
        if (typeof worker.pause === "function") {
          await worker.pause(true).catch(() => {});
        }
      };

      const resumeStageWorker = async () => {
        if (!limitPaused) return;
        limitPaused = false;
        if (typeof worker.resume === "function") {
          await worker.resume().catch(() => {});
        }
      };

      if (typeof worker.processJob === "function") {
        const origProcessJob = worker.processJob.bind(worker);
        worker.processJob = async (job, token, fetchNextCallback) => {
          try {
            return await origProcessJob(job, token, fetchNextCallback);
          } finally {
            const pendingCount = job && typeof job === "object" ? (activeJobRefs.get(job) || 0) : 0;
            if (pendingCount > 0) {
              activeJobRefs.set(job, pendingCount - 1);
              activeInFlight = Math.max(0, activeInFlight - 1);
              logEvent("warn", "batchWorker", "worker_job_exited_without_settlement", {
                queue: qName,
                jobId: job?.id || null,
              });
              notifyIdleWaiters();
              wakeCoordinator();
            }
          }
        };
      }

      worker.on("active", (job) => {
        if (job && typeof job === "object") {
          activeJobRefs.set(job, (activeJobRefs.get(job) || 0) + 1);
        }
        activeInFlight += 1;
        claimedJobs += 1;
        stageStats.claimed += 1;
        const left = config.maxJobs - effectiveClaimed();
        if (left <= 0 || claimedJobs >= config.maxJobs + 50) {
          pauseStageWorker().finally(wakeCoordinator);
        } else if (typeof worker.concurrency === "number" && left < worker.concurrency) {
          worker.concurrency = Math.max(1, left);
        }
      });

      worker.on("completed", (job, result) => {
        if (job && typeof job === "object") {
          const pendingCount = activeJobRefs.get(job) || 0;
          if (pendingCount <= 0) return;
          activeJobRefs.set(job, pendingCount - 1);
        }
        activeInFlight = Math.max(0, activeInFlight - 1);
        if (result && result.status === "abandoned") {
          abandonedJobs += 1;
          stageStats.abandoned += 1;
          if (
            limitPaused &&
            !stopSignal &&
            !signalAborting &&
            !fatalWorkerProtocolError &&
            Date.now() < deadlineAt &&
            effectiveClaimed() < config.maxJobs &&
            claimedJobs < config.maxJobs + 50
          ) {
            resumeStageWorker().finally(() => {
              notifyIdleWaiters();
              wakeCoordinator();
            });
            return;
          }
        } else {
          completedJobs += 1;
          stageStats.completed += 1;
        }
        notifyIdleWaiters();
        wakeCoordinator();
      });

      worker.on("failed", (job, err) => {
        if (job && typeof job === "object") {
          const pendingCount = activeJobRefs.get(job) || 0;
          if (pendingCount <= 0) return;
          activeJobRefs.set(job, pendingCount - 1);
        }
        activeInFlight = Math.max(0, activeInFlight - 1);
        failedJobs += 1;
        stageStats.failed += 1;
        const maxAttempts = Math.max(1, Number(job?.opts?.attempts) || 1);
        const attemptsMade = job?.attemptsMade || 0;
        const isTerminal = err?.name === "UnrecoverableError" || attemptsMade >= maxAttempts;
        if (isTerminal) {
          terminalFailedJobs += 1;
          stageStats.terminalFailed += 1;
        }
        notifyIdleWaiters();
        wakeCoordinator();
      });

      worker.on("error", (err) => {
        workerErrors += 1;
        stageStats.workerErrors += 1;
        const msg = safeErrorMessage(err, db?.sanitizeDbError);
        logEvent("error", "batchWorker", "worker_error", {
          queue: qName,
          error: msg,
        });
        if (/ERR Error running script|Missing lock/i.test(msg)) {
          fatalWorkerProtocolError = true;
          pauseStageWorker().finally(wakeCoordinator);
        } else {
          wakeCoordinator();
        }
      });

      const runPromise =
        typeof worker.run === "function"
          ? worker.run().catch((err) => {
              workerErrors += 1;
              stageStats.workerErrors += 1;
              logEvent("error", "batchWorker", "worker_run_error", {
                queue: qName,
                error: safeErrorMessage(err, db?.sanitizeDbError),
              });
              wakeCoordinator();
            })
          : Promise.resolve();

      const stageEntry = {
        worker,
        getActiveCount: () => activeInFlight,
        waitForIdle,
        runPromise,
      };
      activeStageEntries.push(stageEntry);

      let stalledObservationStartedAt = null;
      const stalledWaitBudgetMs = Math.min(
        config.maxDurationMs,
        config.lockDurationMs + config.stalledIntervalMs * 2 + 3_000,
      );
      const pollStepMs = config.maxDurationMs >= 10_000 ? 500 : 250;

      while (true) {
        if (stopSignal || signalAborting) {
          stopReason = `signal_${stopSignal || "SIGTERM"}`;
          break;
        }

        if (fatalWorkerProtocolError) {
          stopReason = "worker_protocol_error";
          break;
        }

        const nowMs = Date.now();
        if (nowMs >= deadlineAt) {
          stopReason = "max_duration_reached";
          break;
        }

        if (effectiveClaimed() >= config.maxJobs || claimedJobs >= config.maxJobs + 50) {
          await pauseStageWorker();
          if (
            activeInFlight === 0 &&
            (effectiveClaimed() >= config.maxJobs || claimedJobs >= config.maxJobs + 50)
          ) {
            stopReason = "max_jobs_reached";
            break;
          }
        }

        if (activeInFlight === 0 && !limitPaused) {
          const status = await inspectQueueBacklog(
            { [qName]: queue },
            { nowMs, retryCutoffMs: Math.min(deadlineAt, nowMs + config.retryWaitWindowMs) },
          );

          if (status.totalActive > 0) {
            if (!stalledObservationStartedAt) {
              stalledObservationStartedAt = nowMs;
            } else if (nowMs - stalledObservationStartedAt >= stalledWaitBudgetMs) {
              stopReason = "stalled_recovery_timeout";
              break;
            }
          } else {
            stalledObservationStartedAt = null;
          }

          if (!status.hasWork && status.totalActive === 0) {
            await delay(100);
            if (activeInFlight === 0) {
              const recheck = await inspectQueueBacklog(
                { [qName]: queue },
                { nowMs: Date.now(), retryCutoffMs: Math.min(deadlineAt, Date.now() + config.retryWaitWindowMs) },
              );
              if (!recheck.hasWork && recheck.totalActive === 0) {
                break;
              }
            }
          }
        }

        const remainingMs = Math.max(10, Math.min(pollStepMs, deadlineAt - Date.now()));
        await new Promise((resolve) => {
          wakeResolver = resolve;
          const timer = setTimeout(() => {
            if (wakeResolver === resolve) wakeResolver = null;
            resolve();
          }, remainingMs);
          if (timer.unref) timer.unref();
        });
      }

      const stageShutdown = await shutdownStageWorker({
        ...stageEntry,
        shutdownGraceMs: config.shutdownGraceMs,
      });
      stageStats.forcedClose = stageShutdown.forcedClose;
      stageStats.unsettled = Math.max(
        0,
        stageStats.claimed - stageStats.completed - stageStats.abandoned - stageStats.failed,
      );
      if (stageShutdown.forcedClose) {
        forcedShutdown = true;
      }
      const idx = activeStageEntries.indexOf(stageEntry);
      if (idx !== -1) activeStageEntries.splice(idx, 1);
      if (fatalWorkerProtocolError) {
        break;
      }
    }

    const unsettledJobs = Math.max(0, claimedJobs - completedJobs - abandonedJobs - failedJobs);
    const hasFailures =
      browserUnavailable ||
      workerErrors > 0 ||
      forcedShutdown ||
      unsettledJobs > 0 ||
      stopReason === "stalled_recovery_timeout" ||
      stopReason === "worker_protocol_error" ||
      (config.failOnJobFailure && terminalFailedJobs > 0);
    const exitCode = hasFailures ? 1 : 0;

    let batchStatus;
    if (browserUnavailable) {
      batchStatus = "browser_unavailable";
    } else if (hasFailures || terminalFailedJobs > 0) {
      batchStatus = completedJobs > 0 ? "partial_failure" : "failed";
    } else if (stopReason === "drained" && (failedJobs === 0 || (terminalFailedJobs === 0 && completedJobs > 0))) {
      batchStatus = "succeeded";
    } else {
      batchStatus = "partial";
    }

    const summary = {
      exitCode,
      status: batchStatus,
      stopReason,
      forcedShutdown,
      browserUnavailable,
      claimedJobs,
      completedJobs,
      abandonedJobs,
      failedJobs,
      terminalFailedJobs,
      workerErrors,
      unsettledJobs,
      perQueue,
      durationMs: Date.now() - startedAt,
    };
    logEvent(exitCode === 0 ? "info" : "error", "batchWorker", "batch_complete", summary);
    return summary;
  } catch (err) {
    const msg = safeErrorMessage(err, prismaMod?.sanitizeDbError);
    logEvent("error", "batchWorker", "batch_fatal_error", {
      code: err?.code || null,
      error: msg,
      durationMs: Date.now() - startedAt,
    });
    return {
      exitCode: 1,
      stopReason: "fatal_error",
      error: msg,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    for (const [sig, handler] of signalHandlers) {
      process.off(sig, handler);
    }
    for (const entry of activeStageEntries.splice(0)) {
      await shutdownStageWorker({
        ...entry,
        shutdownGraceMs: config.shutdownGraceMs,
      }).catch(() => {});
    }
    await Promise.race([
      closeQueuesFn(Object.values(queuesByName), workerConnection).catch(() => {}),
      delay(2_500),
    ]);
    if (sharedQueueConn && sharedQueueConn !== workerConnection && typeof sharedQueueConn.quit === "function") {
      await Promise.race([
        sharedQueueConn.quit().catch(() => {
          if (typeof sharedQueueConn.disconnect === "function") sharedQueueConn.disconnect();
        }),
        delay(2_000),
      ]);
    }
    if (!config.checkOnly || deps.checkOrphansInPreflight) {
      await Promise.race([disconnectDbFn().catch(() => {}), delay(2_500)]);
    }
  }
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const { loadEnv } = require("./config/loadEnv");
  if (process.env.GITHUB_ACTIONS !== "true") {
    loadEnv({
      includeDotEnvFallback: String(process.env.BATCH_LOAD_DOTENV || "").toLowerCase() === "true",
    });
  }

  let config;
  try {
    config = parseBatchConfig(argv, process.env);
    assertSafeBatchEnvironment({
      env: process.env,
      argv,
      checkOnly: config.checkOnly,
    });
  } catch (err) {
    logEvent("error", "batchWorker", "invalid_config", { error: safeErrorMessage(err) });
    process.exit(1);
  }

  runBatchWorker(config)
    .then((summary) => {
      process.exit(summary.exitCode);
    })
    .catch((err) => {
      logEvent("error", "batchWorker", "unhandled_exit", { error: safeErrorMessage(err) });
      process.exit(1);
    });
}

module.exports = {
  parseBatchConfig,
  assertSafeBatchEnvironment,
  isLoopbackHost,
  inspectQueueBacklog,
  reconcileOrphanedScrapeRuns,
  reconcileStaleQueuedScrapeJobs,
  waitForRedisReady,
  shutdownStageWorker,
  closeWorkersWithGrace,
  runBatchWorker,
  DEFAULT_BATCH_QUEUES,
};
