const prisma = require("../lib/prisma");
const { logSystemActivity } = require("./systemActivityService");
const {
  DELETION_RETENTION_DAYS,
  DELETION_RETENTION_MS,
  getRetentionCutoffDate,
  hardDeleteJobRecords,
  runInTx,
} = require("./jobHistoryService");

const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_INTERVAL_HOURS = 12;

let activeCleanupPromise = null;

/**
 * Permanently deletes jobs (both admin-associated global jobs and user-associated
 * private jobs) whose `deleted_at` timestamp is at least 30 days old in UTC:
 *   deleted_at <= current_utc_time - 30 days
 *
 * Safe to call repeatedly and safe under concurrent restore / multi-instance runs.
 */
async function purgeExpiredDeletedJobs(
  { now = new Date(), batchSize = DEFAULT_BATCH_SIZE, logger = console } = {},
  db = prisma,
) {
  if (activeCleanupPromise) {
    return { skipped: true, reason: "already_running" };
  }

  const run = async () => {
    const currentNow = now instanceof Date ? now : new Date(now);
    const cutoffDate = getRetentionCutoffDate(currentNow);
    const limit = Math.min(500, Math.max(1, Number(batchSize) || DEFAULT_BATCH_SIZE));
    let totalDeletedJobs = 0;
    let totalDeletedTrackedJobs = 0;

    try {
      while (true) {
        const batchResult = await runInTx(db, async (tx) => {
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
        });

        totalDeletedJobs += batchResult.deletedJobs;
        totalDeletedTrackedJobs += batchResult.deletedTrackedJobs;

        if (batchResult.fetched < limit || batchResult.deletedJobs === 0) {
          break;
        }
      }

      // Also remove standalone or global-linked tracked_jobs that stayed soft-deleted for >= 30 days.
      if (db?.trackedJob && typeof db.trackedJob.deleteMany === "function") {
        const extraTracked = await runInTx(db, async (tx) => {
          if (typeof tx.$queryRawUnsafe === "function") {
            const lockedTracked = await tx.$queryRawUnsafe(
              `SELECT id
                 FROM tracked_jobs
                WHERE deleted_at IS NOT NULL
                  AND deleted_at <= $1::timestamptz
                FOR UPDATE SKIP LOCKED`,
              cutoffDate,
            );
            if (!lockedTracked || lockedTracked.length === 0) return { count: 0 };
            return tx.trackedJob.deleteMany({
              where: {
                id: { in: lockedTracked.map((r) => Number(r.id)) },
                deletedAt: { not: null, lte: cutoffDate },
              },
            });
          }
          return tx.trackedJob.deleteMany({
            where: { deletedAt: { not: null, lte: cutoffDate } },
          });
        });
        totalDeletedTrackedJobs += extraTracked?.count || 0;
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
        `[deleted-job-cleanup] completed at=${currentNow.toISOString()} cutoff=${cutoffDate.toISOString()} deletedJobs=${totalDeletedJobs} deletedTrackedJobs=${totalDeletedTrackedJobs}`,
      );

      return {
        ok: true,
        skipped: false,
        cutoffDate: cutoffDate.toISOString(),
        deletedJobs: totalDeletedJobs,
        deletedTrackedJobs: totalDeletedTrackedJobs,
      };
    } catch (err) {
      logger.error(
        `[deleted-job-cleanup] failed at=${currentNow.toISOString()} error=${err?.message || err}`,
      );
      return {
        ok: false,
        skipped: false,
        cutoffDate: cutoffDate.toISOString(),
        deletedJobs: totalDeletedJobs,
        deletedTrackedJobs: totalDeletedTrackedJobs,
        error: err?.message || "cleanup_failed",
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
    purgeExpiredDeletedJobs({ logger }).catch((err) => {
      logger.error(`[deleted-job-cleanup] tick failed: ${err?.message || err}`);
    });

  // Run one initial non-blocking pass shortly after startup so missed cleanups while
  // the host was asleep or offline are caught up automatically.
  const startupDelayMs = Number(process.env.DELETED_JOB_CLEANUP_STARTUP_DELAY_MS) || 15_000;
  const initialTimer = setTimeout(tick, Math.max(0, startupDelayMs));
  if (initialTimer.unref) initialTimer.unref();

  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();

  return { timer, initialTimer, intervalMs };
}

module.exports = {
  DELETION_RETENTION_DAYS,
  DELETION_RETENTION_MS,
  getRetentionCutoffDate,
  purgeExpiredDeletedJobs,
  startDeletedJobCleanupScheduler,
};
