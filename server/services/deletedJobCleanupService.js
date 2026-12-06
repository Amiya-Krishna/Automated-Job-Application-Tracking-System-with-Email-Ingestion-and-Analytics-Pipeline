const prisma = require("../lib/prisma");
const { withDbRetry, sanitizeDbError } = prisma;
const { logSystemActivity } = require("./systemActivityService");
const {
  DELETION_RETENTION_DAYS,
  DELETION_RETENTION_MS,
  getRetentionCutoffDate,
  hardDeleteJobRecords,
  runInTx,
} = require("./jobHistoryService");

const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_INTERVAL_HOURS = 24;

let activeCleanupPromise = null;

async function hasExpiredJobs(db, cutoffDate) {
  const exec = async () => {
    if (typeof db?.$queryRawUnsafe === "function") {
      const rows = await db.$queryRawUnsafe(
        `SELECT 1 FROM jobs WHERE deleted_at IS NOT NULL AND deleted_at <= $1::timestamptz LIMIT 1`,
        cutoffDate,
      );
      return Array.isArray(rows) && rows.length > 0;
    }
    if (db?.jobs && typeof db.jobs.findMany === "function") {
      const rows = await db.jobs.findMany({
        where: { deleted_at: { not: null, lte: cutoffDate } },
        select: { id: true },
        take: 1,
      });
      return Array.isArray(rows) && rows.length > 0;
    }
    return false;
  };
  return typeof withDbRetry === "function"
    ? withDbRetry(exec, { maxRetries: 2, baseDelayMs: 400, operation: "cleanup_precheck_jobs" })
    : exec();
}

async function hasExpiredTrackedJobs(db, cutoffDate) {
  if (!db?.trackedJob || typeof db.trackedJob.deleteMany !== "function") return false;
  const exec = async () => {
    if (typeof db?.$queryRawUnsafe === "function") {
      const rows = await db.$queryRawUnsafe(
        `SELECT 1 FROM tracked_jobs WHERE deleted_at IS NOT NULL AND deleted_at <= $1::timestamptz LIMIT 1`,
        cutoffDate,
      );
      return Array.isArray(rows) && rows.length > 0;
    }
    if (typeof db.trackedJob.findMany === "function") {
      const rows = await db.trackedJob.findMany({
        where: { deletedAt: { not: null, lte: cutoffDate } },
        select: { id: true },
        take: 1,
      });
      return Array.isArray(rows) && rows.length > 0;
    }
    return true;
  };
  return typeof withDbRetry === "function"
    ? withDbRetry(exec, { maxRetries: 2, baseDelayMs: 400, operation: "cleanup_precheck_tracked" })
    : exec();
}

/**
 * Permanently deletes jobs (both admin-associated global jobs and user-associated
 * private jobs) whose `deleted_at` timestamp is at least 30 days old in UTC:
 *   deleted_at <= current_utc_time - 30 days
 *
 * Uses small bounded batches, pre-checks without opening unnecessary interactive
 * transactions, and applies bounded retries only for safe transient DB failures.
 */
async function purgeExpiredDeletedJobs(
  { now = new Date(), batchSize = DEFAULT_BATCH_SIZE, logger = console } = {},
  db = prisma,
) {
  if (activeCleanupPromise) {
    return { skipped: true, reason: "already_running" };
  }

  const run = async () => {
    const startedAt = Date.now();
    const currentNow = now instanceof Date ? now : new Date(now);
    const cutoffDate = getRetentionCutoffDate(currentNow);
    const limit = Math.min(200, Math.max(1, Number(batchSize) || DEFAULT_BATCH_SIZE));
    let totalDeletedJobs = 0;
    let totalDeletedTrackedJobs = 0;

    const runRetryableTx = (fn, opName) =>
      typeof withDbRetry === "function"
        ? withDbRetry(() => runInTx(db, fn), {
            maxRetries: 2,
            baseDelayMs: 500,
            operation: opName,
          })
        : runInTx(db, fn);

    try {
      const anyExpiredJobs = await hasExpiredJobs(db, cutoffDate);

      if (anyExpiredJobs) {
        while (true) {
          const batchResult = await runRetryableTx(async (tx) => {
            let batchRecords = [];

            if (typeof tx.$queryRawUnsafe === "function") {
              const lockedIds = await tx.$queryRawUnsafe(
                `SELECT id
                   FROM jobs
                  WHERE deleted_at IS NOT NULL
                    AND deleted_at <= $1::timestamptz
                  ORDER BY deleted_at ASC, id ASC
                  LIMIT $2::int
                  FOR UPDATE SKIP LOCKED`,
                cutoffDate,
                limit,
              );
              const idList = (lockedIds || []).map((r) => BigInt(r.id));
              if (idList.length > 0) {
                batchRecords = await tx.jobs.findMany({
                  where: {
                    id: { in: idList },
                    deleted_at: { not: null, lte: cutoffDate },
                  },
                  include: { companies: { select: { name: true } } },
                });
              }
            } else if (tx.jobs && typeof tx.jobs.findMany === "function") {
              batchRecords = await tx.jobs.findMany({
                where: {
                  deleted_at: { not: null, lte: cutoffDate },
                },
                include: { companies: { select: { name: true } } },
                orderBy: { deleted_at: "asc" },
                take: limit,
              });
            }

            if (!batchRecords.length) {
              return { fetched: 0, deletedJobs: 0, deletedTrackedJobs: 0 };
            }

            const res = await hardDeleteJobRecords(tx, batchRecords, {
              actor: null,
              reason: `Automatically permanently deleted after ${DELETION_RETENTION_DAYS}-day retention period`,
              deletionType: "AUTO_DELETE_30D",
              isSystemCleanup: true,
              cutoffDate,
            });

            return {
              fetched: batchRecords.length,
              deletedJobs: res.deletedJobs,
              deletedTrackedJobs: res.deletedTrackedJobs,
            };
          }, "cleanup_jobs_batch");

          totalDeletedJobs += batchResult.deletedJobs;
          totalDeletedTrackedJobs += batchResult.deletedTrackedJobs;

          if (batchResult.fetched < limit || batchResult.deletedJobs === 0) {
            break;
          }
        }
      }

      // Also remove standalone or global-linked tracked_jobs that stayed soft-deleted for >= 30 days, in batches.
      if (await hasExpiredTrackedJobs(db, cutoffDate)) {
        while (true) {
          const extraTracked = await runRetryableTx(async (tx) => {
            if (typeof tx.$queryRawUnsafe === "function") {
              const lockedTracked = await tx.$queryRawUnsafe(
                `SELECT id
                   FROM tracked_jobs
                  WHERE deleted_at IS NOT NULL
                    AND deleted_at <= $1::timestamptz
                  ORDER BY deleted_at ASC, id ASC
                  LIMIT $2::int
                  FOR UPDATE SKIP LOCKED`,
                cutoffDate,
                limit,
              );
              if (!lockedTracked || lockedTracked.length === 0) {
                return { fetched: 0, count: 0 };
              }
              const res = await tx.trackedJob.deleteMany({
                where: {
                  id: { in: lockedTracked.map((r) => Number(r.id)) },
                  deletedAt: { not: null, lte: cutoffDate },
                },
              });
              return { fetched: lockedTracked.length, count: res?.count || 0 };
            }
            const res = await tx.trackedJob.deleteMany({
              where: { deletedAt: { not: null, lte: cutoffDate } },
            });
            return { fetched: 0, count: res?.count || 0 };
          }, "cleanup_tracked_jobs_batch");

          totalDeletedTrackedJobs += extraTracked?.count || 0;
          if (!extraTracked || extraTracked.fetched < limit || extraTracked.count === 0) {
            break;
          }
        }
      }

      if (totalDeletedJobs > 0) {
        await logSystemActivity(
          {
            actorUserId: null,
            actorRole: "SYSTEM",
            action: "job_auto_purged",
            targetType: "job",
            targetId: null,
            summary: `Automatically permanently deleted ${totalDeletedJobs} job(s) past ${DELETION_RETENTION_DAYS}-day retention`,
          },
          db,
        );
      }

      logger.info(
        `[deleted-job-cleanup] completed at=${currentNow.toISOString()} cutoff=${cutoffDate.toISOString()} deletedJobs=${totalDeletedJobs} deletedTrackedJobs=${totalDeletedTrackedJobs} durationMs=${Date.now() - startedAt}`,
      );

      return {
        ok: true,
        skipped: false,
        cutoffDate: cutoffDate.toISOString(),
        deletedJobs: totalDeletedJobs,
        deletedTrackedJobs: totalDeletedTrackedJobs,
      };
    } catch (err) {
      const info = typeof sanitizeDbError === "function"
        ? sanitizeDbError(err)
        : { code: err?.code || null, message: err?.message || String(err) };
      logger.error(
        `[deleted-job-cleanup] failed at=${currentNow.toISOString()} code=${info.code || "unknown"} durationMs=${Date.now() - startedAt} error=${info.message}`,
      );
      return {
        ok: false,
        skipped: false,
        cutoffDate: cutoffDate.toISOString(),
        deletedJobs: totalDeletedJobs,
        deletedTrackedJobs: totalDeletedTrackedJobs,
        error: info.message || "cleanup_failed",
      };
    }
  };

  activeCleanupPromise = run().finally(() => {
    activeCleanupPromise = null;
  });

  return activeCleanupPromise;
}

function startDeletedJobCleanupScheduler({ logger = console } = {}) {
  if (process.env.DELETED_JOB_CLEANUP_ENABLED === "false") {
    return null;
  }

  const configuredHours = Number(process.env.DELETED_JOB_CLEANUP_INTERVAL_HOURS);
  const intervalHours =
    Number.isFinite(configuredHours) && configuredHours >= 1 && configuredHours <= 24
      ? configuredHours
      : DEFAULT_INTERVAL_HOURS;
  const intervalMs = intervalHours * 60 * 60 * 1000;

  const tick = () =>
    runScheduledCleanupPass({ logger }).catch((err) => {
      logger.error(`[deleted-job-cleanup] tick failed: ${err?.message || err}`);
    });

  // Run one initial non-blocking pass shortly after startup so missed cleanups while
  // the host was asleep or offline are caught up automatically.
  const startupDelayMs = Number(process.env.DELETED_JOB_CLEANUP_STARTUP_DELAY_MS) || 15_000;
  const initialTimer = setTimeout(tick, Math.max(0, startupDelayMs));
  if (initialTimer.unref) initialTimer.unref();

  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();

  return {
    timer,
    initialTimer,
    intervalMs,
    stop() {
      clearTimeout(initialTimer);
      clearInterval(timer);
    },
  };
}

async function runScheduledCleanupPass({ now = new Date(), batchSize, logger = console } = {}, db = prisma) {
  const { cleanupOldDiscoveryRuns } = require("./discoveryRunCleanupService");
  const jobsResult = await purgeExpiredDeletedJobs({ now, batchSize, logger }, db);
  const discoveryRunsResult = await cleanupOldDiscoveryRuns({ now, batchSize, logger }, db);
  return {
    ...jobsResult,
    ok: Boolean(jobsResult?.ok && discoveryRunsResult?.ok),
    discoveryRuns: discoveryRunsResult,
  };
}

module.exports = {
  DELETION_RETENTION_DAYS,
  DELETION_RETENTION_MS,
  getRetentionCutoffDate,
  purgeExpiredDeletedJobs,
  runScheduledCleanupPass,
  startDeletedJobCleanupScheduler,
};
