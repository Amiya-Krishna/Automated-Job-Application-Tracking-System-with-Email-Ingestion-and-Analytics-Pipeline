const { Worker, UnrecoverableError } = require("bullmq");
const { Prisma } = require("../generated/prisma/client");
const { connection: defaultConnection } = require("../queue");
const { buildWorkerRetentionOptions } = require("../queue/redisConfig");
const prisma = require("../lib/prisma");
const { withDbRetry, sanitizeDbError } = prisma;
const { logEvent } = require("../utils/structuredLog");
const { runDiscovery } = require("../services/jobDiscovery");

const ACTIVE_RUN_STATUSES = ["queued", "running", "retry_pending"];
const TERMINAL_RUN_STATUSES = new Set(["succeeded", "partial", "blocked", "failed"]);

async function claimScrapeRunAttempt(scrapeRunId, prevStartedAt, db = prisma) {
  const prevMs = prevStartedAt ? new Date(prevStartedAt).getTime() : 0;
  const claimStartedAt = new Date(Math.max(Date.now(), prevMs + 1));
  if (!db?.scrapeRun) return { claimed: true, claimStartedAt };

  const exec = async () => {
    if (typeof db.scrapeRun.updateMany === "function") {
      const res = await db.scrapeRun.updateMany({
        where: { id: scrapeRunId, status: { in: ACTIVE_RUN_STATUSES } },
        data: { status: "running", startedAt: claimStartedAt },
      });
      return { claimed: (res?.count || 0) > 0, claimStartedAt };
    }
    if (typeof db.scrapeRun.update === "function") {
      await db.scrapeRun.update({
        where: { id: scrapeRunId },
        data: { status: "running", startedAt: claimStartedAt },
      });
      return { claimed: true, claimStartedAt };
    }
    return { claimed: true, claimStartedAt };
  };

  try {
    return typeof withDbRetry === "function" && (db === prisma || typeof db?.withDbRetry === "function")
      ? await (db?.withDbRetry || withDbRetry)(exec, { maxRetries: 2, operation: "scrape_worker_claim_attempt" })
      : await exec();
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
      return { claimed: false, claimStartedAt };
    }
    throw err;
  }
}

async function recordScrapeRunFailure(
  {
    scrapeRunId,
    err,
    attemptsMade = 0,
    maxAttempts = 1,
    retryPending = false,
    errorCategory = null,
    expectedStartedAt = null,
  },
  db = prisma,
) {
  if (!scrapeRunId || (!db?.scrapeRun?.updateMany && !db?.scrapeRun?.update)) return false;
  const info = typeof sanitizeDbError === "function"
    ? sanitizeDbError(err)
    : { code: null, message: err?.message || String(err) };

  const status = retryPending ? "retry_pending" : "failed";
  const category = errorCategory || (retryPending ? "retry_pending" : "worker_crash");
  const message = retryPending
    ? `Attempt ${attemptsMade + 1} of ${maxAttempts} failed (${info.message}); retry scheduled.`
    : info.message;
  const data = {
    status,
    results: {
      error: {
        status: "error",
        errorCategory: category,
        message,
        found: 0,
        ingested: 0,
        discoveredCount: 0,
        importedCount: 0,
      },
    },
    finishedAt: retryPending ? null : new Date(),
  };

  try {
    const updateRun = async () => {
      if (typeof db.scrapeRun.updateMany === "function") {
        const where = {
          id: scrapeRunId,
          status: { in: ACTIVE_RUN_STATUSES },
        };
        if (expectedStartedAt) where.startedAt = expectedStartedAt;
        const res = await db.scrapeRun.updateMany({ where, data });
        return (res?.count || 0) > 0;
      }

      if (typeof db.scrapeRun.findUnique === "function") {
        const cur = await db.scrapeRun
          .findUnique({ where: { id: scrapeRunId }, select: { id: true, status: true, startedAt: true } })
          .catch(() => null);
        if (!cur || TERMINAL_RUN_STATUSES.has(cur.status)) return false;
        if (
          expectedStartedAt &&
          cur.startedAt &&
          new Date(cur.startedAt).getTime() !== new Date(expectedStartedAt).getTime()
        ) {
          return false;
        }
      }

      await db.scrapeRun.update({ where: { id: scrapeRunId }, data });
      return true;
    };

    return typeof withDbRetry === "function"
      ? await withDbRetry(updateRun, { maxRetries: 2, operation: "scrape_worker_record_failure" })
      : await updateRun();
  } catch (updateErr) {
    if (updateErr instanceof Prisma.PrismaClientKnownRequestError && updateErr.code === "P2025") {
      logEvent("warn", "scrapeWorker", "run_deleted_mid_flight", {
        runId: scrapeRunId,
        stage: "worker_crash",
      });
    } else {
      const uInfo = typeof sanitizeDbError === "function"
        ? sanitizeDbError(updateErr)
        : { message: updateErr?.message || String(updateErr) };
      logEvent("error", "scrapeWorker", "record_failure_failed", {
        runId: scrapeRunId,
        stage: "worker_crash",
        error: uInfo.message,
      });
    }
    return false;
  }
}

async function processScrapeJob(bullJob, { db = prisma, runDiscoveryFn = runDiscovery } = {}) {
  const { scrapeRunId, query, location, sources, limit } = bullJob?.data || {};
  const retryCount = bullJob?.attemptsMade || 0;
  const maxAttempts = Math.max(1, Number(bullJob?.opts?.attempts) || 1);
  const startedAt = Date.now();

  if (!scrapeRunId || !query || typeof query !== "string" || !Array.isArray(sources) || sources.length === 0) {
    throw new UnrecoverableError("Invalid discovery job payload");
  }

  let existing = null;
  if (db?.scrapeRun?.findUnique) {
    const fetchRun = () =>
      db.scrapeRun.findUnique({
        where: { id: scrapeRunId },
        select: { id: true, status: true, startedAt: true },
      });
    const retryHelper =
      typeof db?.withDbRetry === "function"
        ? db.withDbRetry.bind(db)
        : db === prisma && typeof withDbRetry === "function"
          ? withDbRetry
          : null;
    existing = retryHelper
      ? await retryHelper(fetchRun, { maxRetries: 2, operation: "scrape_worker_lookup_run" })
      : await fetchRun();
    if (!existing) {
      logEvent("warn", "scrapeWorker", "run_deleted_before_start", {
        runId: scrapeRunId,
        stage: "worker_start",
      });
      return { status: "abandoned", skipped: true, reason: "run_deleted" };
    }
    if (TERMINAL_RUN_STATUSES.has(existing.status)) {
      logEvent("info", "scrapeWorker", "run_already_finalized", {
        runId: scrapeRunId,
        status: existing.status,
        stage: "worker_start",
      });
      return { status: existing.status, skipped: true, reason: "already_finalized" };
    }
  }

  const { claimed, claimStartedAt } = await claimScrapeRunAttempt(scrapeRunId, existing?.startedAt, db);
  if (!claimed) {
    logEvent("info", "scrapeWorker", "run_claim_skipped", {
      runId: scrapeRunId,
      stage: "worker_start",
    });
    return { status: "abandoned", skipped: true, reason: "already_finalized_or_deleted" };
  }

  logEvent("info", "scrapeWorker", "job_start", {
    runId: scrapeRunId,
    query,
    stage: "worker_start",
    sourcesCount: sources.length,
    retryCount,
  });

  try {
    const result = await runDiscoveryFn(
      {
        scrapeRunId,
        query,
        location,
        sources,
        limit,
        retryCount,
        claimStartedAt,
      },
      db === prisma ? undefined : { db },
    );

    const discoveredCount = Object.values(result.results || {}).reduce(
      (sum, r) => sum + (r?.discoveredCount ?? r?.found ?? 0),
      0,
    );
    const importedCount = Object.values(result.results || {}).reduce(
      (sum, r) => sum + (r?.importedCount ?? r?.ingested ?? 0),
      0,
    );

    logEvent("info", "scrapeWorker", "job_finish", {
      runId: scrapeRunId,
      query,
      stage: "worker_finish",
      status: result.status,
      durationMs: Date.now() - startedAt,
      discoveredCount,
      importedCount,
      retryCount,
    });

    return result;
  } catch (err) {
    const info = typeof sanitizeDbError === "function"
      ? sanitizeDbError(err)
      : { code: null, message: err?.message || String(err) };
    const isUnrecoverable = err instanceof UnrecoverableError || err?.name === "UnrecoverableError";
    const willRetry = !isUnrecoverable && retryCount + 1 < maxAttempts;

    logEvent(willRetry ? "warn" : "error", "scrapeWorker", "job_crash", {
      runId: scrapeRunId,
      query,
      stage: "worker_crash",
      durationMs: Date.now() - startedAt,
      failureCategory: willRetry ? "retry_pending" : "worker_crash",
      code: info.code,
      error: info.message,
      retryCount,
      willRetry,
    });

    await recordScrapeRunFailure(
      {
        scrapeRunId,
        err,
        attemptsMade: retryCount,
        maxAttempts,
        retryPending: willRetry,
        errorCategory: isUnrecoverable ? "unrecoverable_error" : null,
        expectedStartedAt: claimStartedAt,
      },
      db,
    );

    throw err;
  }
}

function createScrapeWorker({
  connection = defaultConnection,
  concurrency = Math.max(1, Number(process.env.SCRAPE_CONCURRENCY) || 2),
  autorun = true,
  stalledInterval = 30000,
  lockDuration = 60000,
  maxStalledCount = 1,
  removeOnComplete,
  removeOnFail,
  db = prisma,
  runDiscoveryFn = runDiscovery,
} = {}) {
  const retentionOpts = buildWorkerRetentionOptions({ removeOnComplete, removeOnFail });
  const worker = new Worker(
    "scrape",
    (bullJob) => processScrapeJob(bullJob, { db, runDiscoveryFn }),
    {
      connection,
      concurrency,
      autorun,
      stalledInterval,
      lockDuration,
      maxStalledCount,
      ...retentionOpts,
    },
  );

  const pendingFailureWrites = new Set();
  const trackWrite = (p) => {
    pendingFailureWrites.add(p);
    p.finally(() => pendingFailureWrites.delete(p));
    return p;
  };

  worker.flushPendingUpdates = async (timeoutMs = 3000) => {
    if (pendingFailureWrites.size === 0) return;
    await Promise.race([
      Promise.allSettled([...pendingFailureWrites]),
      new Promise((resolve) => {
        const t = setTimeout(resolve, timeoutMs);
        if (t.unref) t.unref();
      }),
    ]);
  };

  const origClose = worker.close.bind(worker);
  worker.close = async (force = false) => {
    try {
      return await origClose(force);
    } finally {
      await worker.flushPendingUpdates(3000).catch(() => {});
    }
  };

  worker.on("failed", (job, err) => {
    const info = typeof sanitizeDbError === "function"
      ? sanitizeDbError(err)
      : { message: err?.message || String(err) };
    const scrapeRunId = job?.data?.scrapeRunId || null;
    const attemptsMade = job?.attemptsMade || 0;
    const maxAttempts = Math.max(1, Number(job?.opts?.attempts) || 1);
    const isUnrecoverable = err instanceof UnrecoverableError || err?.name === "UnrecoverableError";
    const isTerminal = isUnrecoverable || attemptsMade >= maxAttempts;

    logEvent("error", "scrapeWorker", "bullmq_failed", {
      jobId: job?.id || null,
      runId: scrapeRunId,
      retryCount: attemptsMade,
      isTerminal,
      error: info.message,
    });

    if (scrapeRunId && isTerminal && db?.scrapeRun?.findUnique) {
      trackWrite(
        (async () => {
          const existing = await db.scrapeRun
            .findUnique({ where: { id: scrapeRunId }, select: { id: true, status: true, startedAt: true } })
            .catch(() => null);
          if (existing && ACTIVE_RUN_STATUSES.includes(existing.status)) {
            await recordScrapeRunFailure(
              {
                scrapeRunId,
                err,
                attemptsMade: Math.max(0, attemptsMade - 1),
                maxAttempts,
                retryPending: false,
                errorCategory: /stalled/i.test(info.message) ? "stalled_limit_exceeded" : "worker_crash",
                expectedStartedAt: existing.startedAt || null,
              },
              db,
            );
          }
        })(),
      );
    }
  });

  return worker;
}

module.exports = {
  createScrapeWorker,
  processScrapeJob,
  recordScrapeRunFailure,
  claimScrapeRunAttempt,
};
