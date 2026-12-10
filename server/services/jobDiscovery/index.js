// Orchestrates the dashboard-triggered "discovery" run: calls each
// requested source's adapter, ingests real returned listings (never fabricates),
// tracks per-source ingestion outcomes/categories honestly, emits structured
// observability logs, and computes an accurate aggregate run status
// (`succeeded` | `partial` | `blocked` | `failed`).

const { Prisma } = require("../../generated/prisma/client");
const prisma = require("../../lib/prisma");
const { isTransientDbError, sanitizeDbError, withDbRetry } = prisma;
const { logEvent, redactSecrets } = require("../../utils/structuredLog");
const { ingestJob } = require("../ingestionService");
const linkedin = require("../../adapters/linkedinJobsAdapter");
const indeed = require("../../adapters/indeedJobsAdapter");
const remotive = require("../../adapters/remotiveJobsAdapter");
const naukri = require("../../adapters/naukriJobsAdapter");
const internshala = require("../../adapters/internshalaJobsAdapter");
const wellfound = require("../../adapters/wellfoundJobsAdapter");
const unstop = require("../../adapters/unstopJobsAdapter");

const ADAPTERS = { linkedin, indeed, remotive, naukri, internshala, wellfound, unstop };

function classifyIngestError(err) {
  if (!err) return "ingestion_failed";
  const code = String(err.code || err?.meta?.code || "").toUpperCase();
  const transient = typeof isTransientDbError === "function" ? isTransientDbError(err) : false;
  if (transient || /^P[12]\d{3}$/.test(code) || /^[0-9A-Z]{5}$/.test(code)) {
    return "database_error";
  }
  if (/column .* is of type|invalid input syntax|prisma|postgres/i.test(String(err.message || ""))) {
    return "database_error";
  }
  return "ingestion_failed";
}

function computeAggregateRunStatus(results) {
  const entries = Object.values(results || {});
  if (entries.length === 0) return "failed";

  const allSucceeded = entries.every(
    (r) => r.status === "ok" && (r.ingestFailedCount || 0) === 0,
  );
  if (allSucceeded) return "succeeded";

  const allUnavailableOrBlocked = entries.every(
    (r) => r.status === "unavailable" || r.status === "blocked",
  );
  if (allUnavailableOrBlocked) return "blocked";

  const hasUsefulCompletion = entries.some(
    (r) =>
      (r.status === "ok" &&
        (r.discoveredCount || r.found || 0) > 0 &&
        (r.ingestFailedCount || 0) === 0) ||
      (r.status === "partial" &&
        ((r.importedCount || r.ingested || 0) > 0 || (r.duplicateCount || 0) > 0)),
  );

  return hasUsefulCompletion ? "partial" : "failed";
}

const ACTIVE_RUN_STATUSES = ["queued", "running", "retry_pending"];
const TERMINAL_RUN_STATUSES = new Set(["succeeded", "partial", "blocked", "failed"]);

// Wraps `scrapeRun.update` / `updateMany` so missing, finalized, or
// newer-worker-claimed rows are never overwritten on retry or late completion.
async function updateScrapeRunIfExists(
  scrapeRunId,
  data,
  db = prisma,
  { allowedStatuses = null, expectedStartedAt = null } = {},
) {
  const exec = async () => {
    try {
      if ((allowedStatuses || expectedStartedAt) && typeof db?.scrapeRun?.updateMany === "function") {
        const where = { id: scrapeRunId };
        if (allowedStatuses) where.status = { in: allowedStatuses };
        if (expectedStartedAt) where.startedAt = expectedStartedAt;
        const res = await db.scrapeRun.updateMany({ where, data });
        if ((res?.count || 0) === 0) {
          logEvent("warn", "jobDiscovery", "run_update_skipped_stale_or_deleted", {
            runId: scrapeRunId,
            stage: "update_run",
          });
          return false;
        }
        return true;
      }

      if ((allowedStatuses || expectedStartedAt) && typeof db?.scrapeRun?.findUnique === "function") {
        const current = await db.scrapeRun
          .findUnique({ where: { id: scrapeRunId }, select: { id: true, status: true, startedAt: true } })
          .catch(() => null);
        if (current) {
          if (current.status && TERMINAL_RUN_STATUSES.has(current.status) && allowedStatuses) {
            return false;
          }
          if (current.status && allowedStatuses && !allowedStatuses.includes(current.status)) {
            return false;
          }
          if (
            expectedStartedAt &&
            current.startedAt &&
            new Date(current.startedAt).getTime() !== new Date(expectedStartedAt).getTime()
          ) {
            return false;
          }
        }
      }

      await db.scrapeRun.update({ where: { id: scrapeRunId }, data });
      return true;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") {
        logEvent("warn", "jobDiscovery", "run_deleted_mid_flight", {
          runId: scrapeRunId,
          stage: "update_run",
        });
        return false;
      }
      throw err;
    }
  };
  return typeof withDbRetry === "function"
    ? withDbRetry(exec, { maxRetries: 2, baseDelayMs: 300, operation: "update_scrape_run" })
    : exec();
}

async function runDiscovery(
  { scrapeRunId, query, location, sources, limit, retryCount = 0, claimStartedAt = null },
  { db = prisma, adapters = ADAPTERS, ingestFn = ingestJob } = {},
) {
  const runStartedAt = Date.now();
  const runMeta = await db.scrapeRun
    .findUnique({ where: { id: scrapeRunId }, select: { userId: true, status: true, startedAt: true } })
    .catch(() => null);
  const adminUserId = runMeta?.userId || null;

  if (claimStartedAt && runMeta?.status && TERMINAL_RUN_STATUSES.has(runMeta.status)) {
    logEvent("info", "jobDiscovery", "run_already_finalized", {
      runId: scrapeRunId,
      status: runMeta.status,
      stage: "run_start",
    });
    return { status: runMeta.status, skipped: true, results: {} };
  }

  const prevStartedMs = runMeta?.startedAt ? new Date(runMeta.startedAt).getTime() : 0;
  if (claimStartedAt && prevStartedMs > new Date(claimStartedAt).getTime()) {
    logEvent("warn", "jobDiscovery", "stale_attempt_before_start", {
      runId: scrapeRunId,
      stage: "run_start",
    });
    return { status: "abandoned", fencedOut: true, results: {} };
  }

  const tokenStartedAt = claimStartedAt
    ? new Date(claimStartedAt)
    : new Date(Math.max(Date.now(), prevStartedMs + 1));

  logEvent("info", "jobDiscovery", "run_start", {
    runId: scrapeRunId,
    query,
    stage: "run_start",
    sourcesCount: Array.isArray(sources) ? sources.length : 0,
    retryCount,
  });

  const stillExists = await updateScrapeRunIfExists(
    scrapeRunId,
    { status: "running", startedAt: tokenStartedAt },
    db,
    claimStartedAt
      ? { allowedStatuses: ACTIVE_RUN_STATUSES, expectedStartedAt: tokenStartedAt }
      : undefined,
  );
  if (!stillExists) {
    return { status: "abandoned", fencedOut: true, results: {} };
  }

  const results = {};

  for (const sourceName of sources || []) {
    const sourceStartedAt = Date.now();
    const adapter = adapters[sourceName];
    if (!adapter) {
      results[sourceName] = {
        status: "error",
        errorCategory: "unknown_source",
        message: `No adapter registered for source "${sourceName}"`,
        found: 0,
        ingested: 0,
        discoveredCount: 0,
        importedCount: 0,
        duplicateCount: 0,
        ingestFailedCount: 0,
        durationMs: Date.now() - sourceStartedAt,
        retries: retryCount,
      };
      logEvent("warn", "jobDiscovery", "source_complete", {
        runId: scrapeRunId,
        source: sourceName,
        query,
        stage: "adapter_lookup",
        durationMs: results[sourceName].durationMs,
        discoveredCount: 0,
        importedCount: 0,
        failureCategory: "unknown_source",
        retryCount,
      });
      continue;
    }

    try {
      logEvent("info", "jobDiscovery", "source_start", {
        runId: scrapeRunId,
        source: sourceName,
        query,
        stage: "adapter_discover",
        retryCount,
      });

      const outcome = await adapter.discover({ query, location, limit });
      const discoveredJobs = Array.isArray(outcome?.jobs) ? outcome.jobs : [];
      const found = discoveredJobs.length;
      let ingested = 0;
      let duplicates = 0;
      let ingestFailedCount = 0;
      let firstIngestError = null;
      let firstIngestCategory = null;

      for (const job of discoveredJobs) {
        try {
          const r = await ingestFn({
            ...job,
            sourceName,
            createdByUserId: adminUserId,
            createdByRole: "ADMIN",
            visibility: "GLOBAL",
            sourceType: "DISCOVERY",
            platform: sourceName,
          });
          if (r.status === "new") ingested += 1;
          else if (r.status === "duplicate") duplicates += 1;
        } catch (err) {
          ingestFailedCount += 1;
          const errInfo = typeof sanitizeDbError === "function"
            ? sanitizeDbError(err)
            : { message: redactSecrets(err?.message || String(err)) };
          const category = classifyIngestError(err);
          if (!firstIngestError) {
            firstIngestError = errInfo.message;
            firstIngestCategory = category;
          }
          logEvent("error", "jobDiscovery", "ingest_failed", {
            runId: scrapeRunId,
            source: sourceName,
            query,
            stage: "ingest",
            failureCategory: category,
            code: errInfo.code || null,
            error: errInfo.message,
            retryCount,
          });
        }
      }

      let sourceStatus = outcome?.status || "ok";
      let errorCategory =
        outcome?.errorCategory ||
        (sourceStatus === "blocked"
          ? "blocked"
          : sourceStatus === "unavailable"
            ? "unavailable"
            : sourceStatus === "error"
              ? "adapter_error"
              : null);
      let sourceMessage = outcome?.message ? redactSecrets(outcome.message) : null;

      if (ingestFailedCount > 0) {
        if (ingested === 0 && duplicates === 0) {
          sourceStatus = "error";
          errorCategory = firstIngestCategory || "ingestion_failed";
          sourceMessage = `Discovered ${found} listing(s), but all ${ingestFailedCount} failed to save: ${firstIngestError}`;
        } else {
          sourceStatus = "partial";
          errorCategory = firstIngestCategory || "partial_ingestion_failure";
          sourceMessage = `Imported ${ingested} new (${duplicates} existing), while ${ingestFailedCount} of ${found} failed to save: ${firstIngestError}`;
        }
      }

      const durationMs = Date.now() - sourceStartedAt;
      results[sourceName] = {
        status: sourceStatus,
        errorCategory,
        message: sourceMessage,
        found,
        ingested,
        discoveredCount: found,
        importedCount: ingested,
        duplicateCount: duplicates,
        ingestFailedCount,
        durationMs,
        retries: retryCount,
      };

      logEvent(sourceStatus === "error" ? "error" : sourceStatus === "ok" ? "info" : "warn", "jobDiscovery", "source_complete", {
        runId: scrapeRunId,
        source: sourceName,
        query,
        stage: "source_complete",
        status: sourceStatus,
        durationMs,
        discoveredCount: found,
        importedCount: ingested,
        duplicateCount: duplicates,
        ingestFailedCount,
        failureCategory: errorCategory,
        retryCount,
      });
    } catch (err) {
      const durationMs = Date.now() - sourceStartedAt;
      const errInfo = typeof sanitizeDbError === "function"
        ? sanitizeDbError(err)
        : { message: redactSecrets(err?.message || String(err)) };
      const errorCategory = classifyIngestError(err);

      results[sourceName] = {
        status: "error",
        errorCategory,
        message: errInfo.message,
        found: 0,
        ingested: 0,
        discoveredCount: 0,
        importedCount: 0,
        duplicateCount: 0,
        ingestFailedCount: 0,
        durationMs,
        retries: retryCount,
      };

      logEvent("error", "jobDiscovery", "source_complete", {
        runId: scrapeRunId,
        source: sourceName,
        query,
        stage: "adapter_discover",
        status: "error",
        durationMs,
        discoveredCount: 0,
        importedCount: 0,
        failureCategory: errorCategory,
        error: errInfo.message,
        retryCount,
      });
    }
  }

  const finalStatus = computeAggregateRunStatus(results);
  const totalDiscovered = Object.values(results).reduce((s, r) => s + (r.discoveredCount || 0), 0);
  const totalImported = Object.values(results).reduce((s, r) => s + (r.importedCount || 0), 0);
  const failureCategories = [...new Set(Object.values(results).map((r) => r.errorCategory).filter(Boolean))];

  const persisted = await updateScrapeRunIfExists(
    scrapeRunId,
    {
      status: finalStatus,
      results,
      finishedAt: new Date(),
    },
    db,
    claimStartedAt
      ? { allowedStatuses: ACTIVE_RUN_STATUSES, expectedStartedAt: tokenStartedAt }
      : undefined,
  );

  if (!persisted) {
    logEvent("warn", "jobDiscovery", "stale_attempt_completion_skipped", {
      runId: scrapeRunId,
      query,
      stage: "run_complete",
      status: finalStatus,
      retryCount,
    });
    return { status: "abandoned", fencedOut: true, results };
  }

  logEvent(finalStatus === "failed" ? "error" : finalStatus === "succeeded" ? "info" : "warn", "jobDiscovery", "run_complete", {
    runId: scrapeRunId,
    query,
    stage: "run_complete",
    status: finalStatus,
    durationMs: Date.now() - runStartedAt,
    discoveredCount: totalDiscovered,
    importedCount: totalImported,
    failureCategory: failureCategories.join(",") || null,
    retryCount,
  });

  return { status: finalStatus, results };
}

module.exports = {
  runDiscovery,
  ADAPTERS,
  computeAggregateRunStatus,
  classifyIngestError,
};
