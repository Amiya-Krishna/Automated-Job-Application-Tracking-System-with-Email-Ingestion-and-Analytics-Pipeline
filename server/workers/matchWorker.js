const { Worker, UnrecoverableError } = require("bullmq");
const { connection: defaultConnection } = require("../queue");
const { buildWorkerRetentionOptions } = require("../queue/redisConfig");
const prisma = require("../lib/prisma");
const { query, sanitizeDbError, withDbRetry } = prisma;
const { scoreTfIdf } = require("../services/matchingService");
const { redactSecrets } = require("../utils/structuredLog");

const MATCH_THRESHOLD = 70;

function resolveQueryFn(db) {
  if (db && typeof db.query === "function") return db.query.bind(db);
  return query;
}

function resolveRetryFn(db) {
  if (db) {
    return typeof db.withDbRetry === "function" ? db.withDbRetry.bind(db) : (fn) => fn(0);
  }
  return typeof withDbRetry === "function" ? withDbRetry : (fn) => fn(0);
}

async function scoreJobForProfile(job, profile, corpus, { db = null } = {}) {
  const result = scoreTfIdf(job, profile, corpus);
  const runQuery = resolveQueryFn(db);
  const runWithRetry = resolveRetryFn(db);

  await runWithRetry(
    () =>
      runQuery(
        `INSERT INTO match_scores (job_id, profile_id, method, score, explanation)
         VALUES ($1,$2,$3,$4,$5::jsonb)
         ON CONFLICT (job_id, profile_id, method) DO UPDATE
           SET score = $4, explanation = $5::jsonb, scored_at = now()`,
        [
          job.id,
          profile.id,
          result.method,
          result.score,
          JSON.stringify(result.explanation),
        ],
      ),
    { maxRetries: 2, baseDelayMs: 250, operation: "match_upsert_score" },
  );

  return result;
}

async function processMatchJob(bullJob, { db = null } = {}) {
  const jobId = bullJob?.data?.jobId;
  if (jobId === undefined || jobId === null || jobId === "") {
    throw new UnrecoverableError("Invalid match job payload: missing jobId");
  }
  const runQuery = resolveQueryFn(db);
  const runWithRetry = resolveRetryFn(db);

  const { rows: jobRows } = await runQuery("SELECT * FROM jobs WHERE id = $1 AND deleted_at IS NULL", [
    jobId,
  ]);
  const job = jobRows[0];
  if (!job) return { status: "skipped", reason: "deleted_or_not_found", jobId };

  if (String(job.description || "").trim().length < 20) {
    return { status: "skipped", reason: "insufficient_description", jobId };
  }

  const ownerUserId = job.owner_user_id || null;

  const profiles = ownerUserId
    ? (
        await runQuery(
          "SELECT up.* FROM user_profile up JOIN users u ON u.id = up.user_id WHERE up.user_id = $1 AND u.role = 'user'",
          [ownerUserId],
        )
      ).rows
    : (
        await runQuery(
          "SELECT up.* FROM user_profile up JOIN users u ON u.id = up.user_id WHERE up.user_id IS NOT NULL AND u.role = 'user'",
        )
      ).rows;

  if (!profiles.length) {
    console.info(
      `[matchWorker] job=${jobId} skipped: no profile${ownerUserId ? ` for user=${ownerUserId}` : "s exist yet"}`,
    );
    return { status: "skipped", reason: "no_profile", jobId };
  }

  const { rows: corpusRows } = await runQuery(
    "SELECT description FROM jobs WHERE id != $1 AND deleted_at IS NULL AND length(trim(description)) >= 20 AND (owner_user_id IS NULL OR owner_user_id = $2::int) ORDER BY scraped_at DESC LIMIT 200",
    [jobId, ownerUserId],
  );
  const corpus = corpusRows.map((r) => r.description);

  const results = [];
  for (const profile of profiles) {
    results.push(await scoreJobForProfile(job, profile, corpus, { db }));
  }

  const bestScore = Math.max(...results.map((r) => r.score));
  const newStatus = bestScore >= MATCH_THRESHOLD ? "matched" : "scored";
  await runWithRetry(
    () =>
      runQuery(
        "UPDATE jobs SET status = $1 WHERE id = $2 AND status = 'new'",
        [newStatus, jobId],
      ),
    { maxRetries: 2, baseDelayMs: 250, operation: "match_update_job_status" },
  );

  return { status: "ok", jobId, scored: results.length };
}

function createMatchWorker({
  connection = defaultConnection,
  concurrency = Math.max(1, Number(process.env.MATCH_CONCURRENCY) || 2),
  autorun = true,
  stalledInterval = 30000,
  lockDuration = 30000,
  maxStalledCount = 1,
  removeOnComplete,
  removeOnFail,
  db = null,
} = {}) {
  const retentionOpts = buildWorkerRetentionOptions({ removeOnComplete, removeOnFail });
  const worker = new Worker("match", (bullJob) => processMatchJob(bullJob, { db }), {
    connection,
    concurrency,
    autorun,
    stalledInterval,
    lockDuration,
    maxStalledCount,
    ...retentionOpts,
  });

  worker.on("failed", (job, err) => {
    const safeMsg = typeof sanitizeDbError === "function"
      ? sanitizeDbError(err).message
      : redactSecrets(err?.message || String(err));
    console.error(`[matchWorker] job ${job?.id} failed:`, safeMsg);
  });

  return worker;
}

module.exports = { createMatchWorker, processMatchJob, scoreJobForProfile };
