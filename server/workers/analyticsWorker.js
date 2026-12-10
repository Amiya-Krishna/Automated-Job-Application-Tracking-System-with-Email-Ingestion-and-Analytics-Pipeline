const { Worker } = require("bullmq");
const { connection: defaultConnection } = require("../queue");
const { buildWorkerRetentionOptions } = require("../queue/redisConfig");
const prisma = require("../lib/prisma");
const { query, sanitizeDbError } = prisma;
const { redactSecrets } = require("../utils/structuredLog");

const ROLLUP_SQL = `
  INSERT INTO analytics_daily (day, jobs_scraped, jobs_matched, applications_sent, responses, response_rate_pct, refreshed_at)
  SELECT
      date_trunc('day', j.scraped_at)::date AS day,
      count(*) FILTER (WHERE j.status != 'duplicate') AS jobs_scraped,
      count(*) FILTER (WHERE ms.score >= 70) AS jobs_matched,
      count(*) FILTER (WHERE a.status = 'applied') AS applications_sent,
      count(*) FILTER (WHERE a.status IN ('interview','offer')) AS responses,
      round(
          count(*) FILTER (WHERE a.status IN ('interview','offer'))::numeric
          / NULLIF(count(*) FILTER (WHERE a.status = 'applied'), 0) * 100, 1
      ) AS response_rate_pct,
      now()
  FROM jobs j
  LEFT JOIN match_scores ms ON ms.job_id = j.id AND ms.method = 'tfidf'
  LEFT JOIN applications a ON a.job_id = j.id
  WHERE j.owner_user_id IS NULL  -- global catalog only; users' private jobs never enter a shared rollup
    AND j.deleted_at IS NULL
  GROUP BY 1
  ON CONFLICT (day) DO UPDATE SET
      jobs_scraped = EXCLUDED.jobs_scraped,
      jobs_matched = EXCLUDED.jobs_matched,
      applications_sent = EXCLUDED.applications_sent,
      responses = EXCLUDED.responses,
      response_rate_pct = EXCLUDED.response_rate_pct,
      refreshed_at = now();
`;

async function processAnalyticsJob({ db = null } = {}) {
  const runQuery = db && typeof db.query === "function" ? db.query.bind(db) : query;
  await runQuery(ROLLUP_SQL);
  return { refreshedAt: new Date().toISOString() };
}

function createAnalyticsWorker({
  connection = defaultConnection,
  concurrency = 1,
  autorun = true,
  stalledInterval = 30000,
  lockDuration = 30000,
  maxStalledCount = 1,
  removeOnComplete,
  removeOnFail,
  db = null,
} = {}) {
  const retentionOpts = buildWorkerRetentionOptions({ removeOnComplete, removeOnFail });
  const worker = new Worker("analytics", () => processAnalyticsJob({ db }), {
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
    console.error("[analyticsWorker] rollup failed:", safeMsg);
  });

  return worker;
}

module.exports = { createAnalyticsWorker, processAnalyticsJob, ROLLUP_SQL };
