const crypto = require("crypto");
const prisma = require("../lib/prisma");
const { withDbRetry, sanitizeDbError } = prisma;
const {
  connection: defaultRedisConnection,
  scrapeQueue: defaultScrapeQueue,
  isQueueReady,
} = require("../queue");
const { logSystemActivity } = require("./systemActivityService");
const { runInTx, parsePositiveInt } = require("./jobHistoryService");

const DISCOVERY_RUN_RETENTION_DAYS = 30;
const DISCOVERY_RUN_RETENTION_MS = DISCOVERY_RUN_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;
const LOCK_KEY = "lock:tracktrail:discovery-run-cleanup";
const LOCK_TTL_SECONDS = 300;
const REMOVABLE_QUEUE_STATES = new Set(["waiting", "delayed", "prioritized", "failed", "completed"]);

function isScrapeQueueUsable(q) {
  if (!q || typeof q.getJob !== "function") return false;
  if (typeof isQueueReady === "function") return isQueueReady(q);
  const conn = q.opts?.connection;
  if (!conn) return true;
  return conn.status === "ready";
}

async function removeQueuedScrapeJobs(entries = [], scrapeQueue = defaultScrapeQueue) {
  if (!entries.length || !isScrapeQueueUsable(scrapeQueue)) return 0;
  let removed = 0;
  for (const entry of entries) {
    const candidateIds = [
      entry?.bullJobId,
      entry?.id ? `scrape-run-${entry.id}` : null,
    ].filter(Boolean);
    for (const jobId of new Set(candidateIds)) {
      try {
        const job = await scrapeQueue.getJob(jobId);
        if (!job) continue;
        const state = typeof job.getState === "function" ? await job.getState() : null;
        if (!state || REMOVABLE_QUEUE_STATES.has(state)) {
          if (typeof job.remove === "function") {
            await job.remove();
            removed += 1;
          }
        }
      } catch {
        // Best-effort cleanup: DB deletion already committed; worker also guards deleted runs.
      }
    }
  }
  return removed;
}

let activeRunCleanupPromise = null;

class DiscoveryRunActionError extends Error {
  constructor(status, message, code = "discovery_run_error") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function getDiscoveryRunCutoffDate(now = new Date()) {
  const current = now instanceof Date ? now : new Date(now);
  return new Date(current.getTime() - DISCOVERY_RUN_RETENTION_MS);
}

async function acquireDistributedLock(redis = defaultRedisConnection, key = LOCK_KEY, ttlSeconds = LOCK_TTL_SECONDS) {
  if (!redis || redis.status !== "ready" || typeof redis.set !== "function") {
    return { acquired: true, token: null, distributed: false };
  }
  const token = crypto.randomUUID();
  try {
    const res = await redis.set(key, token, "EX", ttlSeconds, "NX");
    return { acquired: res === "OK", token, distributed: true };
  } catch {
    // Fall back to in-process + PostgreSQL SKIP LOCKED if Redis hiccups.
    return { acquired: true, token: null, distributed: false };
  }
}

async function releaseDistributedLock(redis = defaultRedisConnection, key = LOCK_KEY, token = null) {
  if (!token || !redis || redis.status !== "ready") return;
  try {
    if (typeof redis.eval === "function") {
      await redis.eval(
        'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end',
        1,
        key,
        token,
      );
      return;
    }
    if (typeof redis.get === "function" && typeof redis.del === "function") {
      const cur = await redis.get(key);
      if (cur === token) await redis.del(key);
    }
  } catch {
    // TTL guarantees release even if cleanup disconnect fails.
  }
}

/**
 * Permanently deletes a single ScrapeRun belonging to the requesting admin.
 * Does NOT touch any jobs, applications, user records, or unrelated analytics:
 * `scrape_runs` has no downstream foreign-key references anywhere in schema.prisma.
 */
async function deleteDiscoveryRun({ runId, userId, isAdmin = true, scrapeQueue = defaultScrapeQueue }, db = prisma) {
  if (!isAdmin) {
    throw new DiscoveryRunActionError(403, "Administrator permission required", "admin_required");
  }
  const parsedId = parsePositiveInt(runId);
  if (!parsedId) {
    throw new DiscoveryRunActionError(400, "Invalid run id", "invalid_run_id");
  }
  const actorId = parsePositiveInt(userId);
  if (!actorId) {
    throw new DiscoveryRunActionError(401, "Authentication required", "unauthorized");
  }

  let deletedEntry = { id: parsedId, bullJobId: null };
  const result = await runInTx(db, async (tx) => {
    const repo = tx?.scrapeRun || db?.scrapeRun;
    if (!repo) {
      throw new DiscoveryRunActionError(500, "Discovery run store unavailable", "store_unavailable");
    }

    if (typeof repo.findUnique === "function") {
      const existing = await repo.findUnique({
        where: { id: parsedId },
        select: { id: true, userId: true, query: true, bullJobId: true },
      });
      if (!existing) {
        throw new DiscoveryRunActionError(404, "Run not found", "run_not_found");
      }
      if (Number(existing.userId) !== actorId) {
        throw new DiscoveryRunActionError(
          403,
          "You do not have permission to delete this discovery run",
          "forbidden_run_delete",
        );
      }

      const delRes = await repo.deleteMany({
        where: { id: parsedId, userId: actorId },
      });
      if (!delRes || delRes.count === 0) {
        throw new DiscoveryRunActionError(404, "Run not found", "run_not_found");
      }
      deletedEntry = { id: parsedId, bullJobId: existing.bullJobId || null };

      await logSystemActivity(
        {
          actorUserId: actorId,
          actorRole: "ADMIN",
          action: "discovery_run_deleted",
          targetType: "scrape_run",
          targetId: String(parsedId),
          summary: `Admin permanently deleted discovery run #${parsedId} ("${String(existing.query || "").slice(0, 80)}")`,
        },
        tx,
      );

      return { id: parsedId, permanentlyDeleted: true };
    }

    // Minimal mock fallback when only deleteMany is provided.
    const delRes = await repo.deleteMany({
      where: { id: parsedId, userId: actorId },
    });
    if (!delRes || delRes.count === 0) {
      throw new DiscoveryRunActionError(404, "Run not found", "run_not_found");
    }
    return { id: parsedId, permanentlyDeleted: true };
  });

  await removeQueuedScrapeJobs([deletedEntry], scrapeQueue);
  return result;
}

async function hasOldDiscoveryRuns(db, cutoffDate) {
  const exec = async () => {
    if (typeof db?.$queryRawUnsafe === "function") {
      const rows = await db.$queryRawUnsafe(
        `SELECT 1 FROM scrape_runs WHERE created_at < $1::timestamptz LIMIT 1`,
        cutoffDate,
      );
      return Array.isArray(rows) && rows.length > 0;
    }
    if (db?.scrapeRun && typeof db.scrapeRun.findMany === "function") {
      const rows = await db.scrapeRun.findMany({
        where: { createdAt: { lt: cutoffDate } },
        select: { id: true },
        take: 1,
      });
      return Array.isArray(rows) && rows.length > 0;
    }
    return false;
  };
  return typeof withDbRetry === "function"
    ? withDbRetry(exec, { maxRetries: 2, baseDelayMs: 400, operation: "discovery_run_precheck" })
    : exec();
}

/**
 * Permanently deletes discovery runs (`scrape_runs`) older than 30 days in UTC:
 *   createdAt < current_utc_time - 30 days
 *
 * Uses `createdAt` (non-null UTC creation timestamp on every row), small batches,
 * bounded retries for transient DB errors, in-process deduplication, and Redis
 * distributed locking when Redis is connected. Never touches imported jobs.
 */
async function cleanupOldDiscoveryRuns(
  {
    now = new Date(),
    batchSize = DEFAULT_BATCH_SIZE,
    logger = console,
    lockClient = defaultRedisConnection,
    scrapeQueue = defaultScrapeQueue,
  } = {},
  db = prisma,
) {
  if (activeRunCleanupPromise) {
    return {
      ok: true,
      skipped: true,
      reason: "already_running",
      retentionDays: DISCOVERY_RUN_RETENTION_DAYS,
      deleted: 0,
      batches: 0,
    };
  }

  const run = async () => {
    const startedAt = Date.now();
    const currentNow = now instanceof Date ? now : new Date(now);
    const cutoffDate = getDiscoveryRunCutoffDate(currentNow);
    const limit = Math.min(500, Math.max(1, Number(batchSize) || DEFAULT_BATCH_SIZE));
    let totalDeleted = 0;
    let batches = 0;

    const lock = await acquireDistributedLock(lockClient);
    if (!lock.acquired) {
      logger.info(`[discovery-run-cleanup] skipped reason=locked_by_another_worker`);
      return {
        ok: true,
        skipped: true,
        reason: "locked_by_another_worker",
        retentionDays: DISCOVERY_RUN_RETENTION_DAYS,
        cutoffDate: cutoffDate.toISOString(),
        deleted: 0,
        batches: 0,
      };
    }

    const runRetryableTx = (fn) =>
      typeof withDbRetry === "function"
        ? withDbRetry(() => runInTx(db, fn), {
            maxRetries: 2,
            baseDelayMs: 400,
            operation: "discovery_run_cleanup_batch",
          })
        : runInTx(db, fn);

    try {
      const anyEligible = await hasOldDiscoveryRuns(db, cutoffDate);

      if (anyEligible) {
        while (true) {
          const batchResult = await runRetryableTx(async (tx) => {
            if (typeof tx?.$queryRawUnsafe === "function") {
              const lockedRows = await tx.$queryRawUnsafe(
                `SELECT id, bull_job_id AS "bullJobId"
                   FROM scrape_runs
                  WHERE created_at < $1::timestamptz
                  ORDER BY created_at ASC, id ASC
                  LIMIT $2::int
                  FOR UPDATE SKIP LOCKED`,
                cutoffDate,
                limit,
              );
              const entries = (lockedRows || [])
                .map((r) => ({ id: Number(r.id), bullJobId: r.bullJobId || null }))
                .filter((r) => Number.isInteger(r.id));
              const ids = entries.map((r) => r.id);
              if (ids.length === 0) return { fetched: 0, count: 0, entries: [] };

              if (tx.scrapeRun && typeof tx.scrapeRun.deleteMany === "function") {
                const del = await tx.scrapeRun.deleteMany({
                  where: { id: { in: ids }, createdAt: { lt: cutoffDate } },
                });
                return { fetched: ids.length, count: del?.count || 0, entries };
              }

              const deletedRows = await tx.$queryRawUnsafe(
                `DELETE FROM scrape_runs
                  WHERE id = ANY($1::int[])
                    AND created_at < $2::timestamptz
                  RETURNING id`,
                ids,
                cutoffDate,
              );
              return { fetched: ids.length, count: Array.isArray(deletedRows) ? deletedRows.length : 0, entries };
            }

            if (tx?.scrapeRun && typeof tx.scrapeRun.findMany === "function") {
              const rows = await tx.scrapeRun.findMany({
                where: { createdAt: { lt: cutoffDate } },
                select: { id: true, bullJobId: true },
                orderBy: { createdAt: "asc" },
                take: limit,
              });
              if (!rows.length) return { fetched: 0, count: 0, entries: [] };

              const del = await tx.scrapeRun.deleteMany({
                where: {
                  id: { in: rows.map((r) => r.id) },
                  createdAt: { lt: cutoffDate },
                },
              });
              return {
                fetched: rows.length,
                count: del?.count || 0,
                entries: rows.map((r) => ({ id: r.id, bullJobId: r.bullJobId || null })),
              };
            }

            return { fetched: 0, count: 0, entries: [] };
          });

          if (batchResult.count > 0 && batchResult.entries?.length) {
            await removeQueuedScrapeJobs(batchResult.entries, scrapeQueue);
          }

          totalDeleted += batchResult.count;
          if (batchResult.count > 0) batches += 1;

          if (batchResult.fetched < limit || batchResult.count === 0) {
            break;
          }
        }
      }

      if (totalDeleted > 0) {
        await logSystemActivity(
          {
            actorUserId: null,
            actorRole: "SYSTEM",
            action: "discovery_runs_auto_purged",
            targetType: "scrape_run",
            targetId: null,
            summary: `Automatically permanently deleted ${totalDeleted} discovery run(s) older than ${DISCOVERY_RUN_RETENTION_DAYS} days`,
          },
          db,
        );
      }

      logger.info(
        `[discovery-run-cleanup] completed deleted=${totalDeleted} retentionDays=${DISCOVERY_RUN_RETENTION_DAYS} batches=${batches} cutoff=${cutoffDate.toISOString()} durationMs=${Date.now() - startedAt}`,
      );

      return {
        ok: true,
        skipped: false,
        retentionDays: DISCOVERY_RUN_RETENTION_DAYS,
        cutoffDate: cutoffDate.toISOString(),
        deleted: totalDeleted,
        batches,
      };
    } catch (err) {
      const info = typeof sanitizeDbError === "function"
        ? sanitizeDbError(err)
        : { code: err?.code || null, message: err?.message || String(err) };
      logger.error(
        `[discovery-run-cleanup] failed code=${info.code || "unknown"} deleted=${totalDeleted} retentionDays=${DISCOVERY_RUN_RETENTION_DAYS} durationMs=${Date.now() - startedAt} error=${info.message}`,
      );
      return {
        ok: false,
        skipped: false,
        retentionDays: DISCOVERY_RUN_RETENTION_DAYS,
        cutoffDate: cutoffDate.toISOString(),
        deleted: totalDeleted,
        batches,
        error: info.message || "discovery_run_cleanup_failed",
      };
    } finally {
      await releaseDistributedLock(lockClient, LOCK_KEY, lock.token);
    }
  };

  activeRunCleanupPromise = run().finally(() => {
    activeRunCleanupPromise = null;
  });

  return activeRunCleanupPromise;
}

module.exports = {
  DISCOVERY_RUN_RETENTION_DAYS,
  DISCOVERY_RUN_RETENTION_MS,
  DiscoveryRunActionError,
  getDiscoveryRunCutoffDate,
  acquireDistributedLock,
  releaseDistributedLock,
  removeQueuedScrapeJobs,
  deleteDiscoveryRun,
  cleanupOldDiscoveryRuns,
};
