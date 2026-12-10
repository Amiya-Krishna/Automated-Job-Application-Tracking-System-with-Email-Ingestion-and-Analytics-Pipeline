const { Worker } = require("bullmq");
const { connection: defaultConnection } = require("../queue");
const { buildWorkerRetentionOptions } = require("../queue/redisConfig");
const { ingestJob } = require("../services/ingestionService");
const prisma = require("../lib/prisma");
const { sanitizeDbError } = prisma;
const { redactSecrets } = require("../utils/structuredLog");

async function processIngestJob(bullJob, { db = prisma, ingestFn = ingestJob } = {}) {
  console.info(`[ingestWorker] started job=${bullJob.id}`);

  const result = await ingestFn(bullJob.data);

  console.info(
    `[ingestWorker] completed job=${bullJob.id} status=${result.status} jobId=${result.jobId || "n/a"}`,
  );

  const trackedJobId = bullJob.data?.trackedJobId;
  const resolvedJobId =
    result.status === "duplicate" ? result.canonicalJobId : result.jobId;
  const creatorUserId = Number(bullJob.data?.createdByUserId || bullJob.data?.ownerUserId);
  if (trackedJobId && resolvedJobId && Number.isInteger(creatorUserId) && creatorUserId > 0) {
    try {
      await db.trackedJob.updateMany({
        where: { id: Number(trackedJobId), userId: creatorUserId },
        data: { engineJobId: BigInt(resolvedJobId) },
      });
    } catch (err) {
      const safeErr = typeof sanitizeDbError === "function" ? sanitizeDbError(err).message : redactSecrets(err?.message);
      console.warn(
        `[ingestWorker] could not link tracked_job=${trackedJobId} to engine job=${resolvedJobId}:`,
        safeErr,
      );
    }
  }

  return result;
}

function createIngestWorker({
  connection = defaultConnection,
  concurrency = Math.max(1, Number(process.env.INGEST_CONCURRENCY) || 2),
  autorun = true,
  stalledInterval = 30000,
  lockDuration = 30000,
  maxStalledCount = 1,
  removeOnComplete,
  removeOnFail,
  db = prisma,
  ingestFn = ingestJob,
} = {}) {
  const retentionOpts = buildWorkerRetentionOptions({ removeOnComplete, removeOnFail });
  const worker = new Worker(
    "ingest",
    (bullJob) => processIngestJob(bullJob, { db, ingestFn }),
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

  worker.on("completed", (job) => {
    console.info(`[ingestWorker] finalized job=${job.id}`);
  });

  worker.on("failed", (job, err) => {
    const safeMsg = typeof sanitizeDbError === "function"
      ? sanitizeDbError(err).message
      : redactSecrets(err?.message || String(err));
    console.error(
      `[ingestWorker] job=${job?.id || "unknown"} failed attempt=${job?.attemptsMade || 0}: ${safeMsg}`,
    );
  });

  return worker;
}

module.exports = { createIngestWorker, processIngestJob };
