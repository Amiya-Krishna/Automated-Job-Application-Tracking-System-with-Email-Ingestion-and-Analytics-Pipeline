const { Worker } = require("bullmq");
const { Prisma } = require("../generated/prisma/client");
const { connection } = require("../queue");
const prisma = require("../lib/prisma");
const { withDbRetry, sanitizeDbError } = prisma;
const { logEvent } = require("../utils/structuredLog");
const { runDiscovery } = require("../services/jobDiscovery");

const scrapeWorker = new Worker(
  "scrape",
  async (bullJob) => {
    const { scrapeRunId, query, location, sources, limit } = bullJob.data;
    const retryCount = bullJob.attemptsMade || 0;
    const startedAt = Date.now();

    logEvent("info", "scrapeWorker", "job_start", {
      runId: scrapeRunId,
      query,
      stage: "worker_start",
      sourcesCount: Array.isArray(sources) ? sources.length : 0,
      retryCount,
    });

    try {
      const result = await runDiscovery({
        scrapeRunId,
        query,
        location,
        sources,
        limit,
        retryCount,
      });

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

      logEvent("error", "scrapeWorker", "job_crash", {
        runId: scrapeRunId,
        query,
        stage: "worker_crash",
        durationMs: Date.now() - startedAt,
        failureCategory: "worker_crash",
        code: info.code,
        error: info.message,
        retryCount,
      });

      try {
        const markFailed = () =>
          prisma.scrapeRun.update({
            where: { id: scrapeRunId },
            data: {
              status: "failed",
              results: {
                error: {
                  status: "error",
                  errorCategory: "worker_crash",
                  message: info.message,
                  found: 0,
                  ingested: 0,
                  discoveredCount: 0,
                  importedCount: 0,
                },
              },
              finishedAt: new Date(),
            },
          });

        if (typeof withDbRetry === "function") {
          await withDbRetry(markFailed, { maxRetries: 2, operation: "scrape_worker_mark_failed" });
        } else {
          await markFailed();
        }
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
      }

      throw err;
    }
  },
  { connection, concurrency: 2, removeOnComplete: true, removeOnFail: false },
);

scrapeWorker.on("failed", (job, err) => {
  const info = typeof sanitizeDbError === "function"
    ? sanitizeDbError(err)
    : { message: err?.message || String(err) };
  logEvent("error", "scrapeWorker", "bullmq_failed", {
    jobId: job?.id || null,
    runId: job?.data?.scrapeRunId || null,
    retryCount: job?.attemptsMade || 0,
    error: info.message,
  });
});

module.exports = scrapeWorker;
