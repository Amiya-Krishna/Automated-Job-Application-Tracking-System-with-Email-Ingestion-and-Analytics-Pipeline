const { Worker } = require("bullmq");
const { connection } = require("../queue");
const { ingestJob } = require("../services/ingestionService");
const prisma = require("../lib/prisma");

const ingestWorker = new Worker(
  "ingest",
  async (bullJob) => {
    console.info(`[ingestWorker] started job=${bullJob.id}`);

    const result = await ingestJob(bullJob.data);

    console.info(
      `[ingestWorker] completed job=${bullJob.id} status=${result.status} jobId=${result.jobId || "n/a"}`,
    );

    // If this ingest came from the manual-tracker bridge (engineBridge.js),
    // write the resulting engine job id back onto the TrackedJob so the
    // Applied Jobs UI can surface a match score for it once matchWorker
    // scores it. Best-effort: never fail the ingest job over this.
    //
    // For duplicates, always link to canonicalJobId rather than the
    // per-instance inert "duplicate" row (result.jobId) — match_scores are
    // written against the canonical job (see ingestionService.js's
    // duplicate branch), so linking to the inert row instead would leave
    // engine_job_id pointing at a job with no score ever attached to it.
    const trackedJobId = bullJob.data?.trackedJobId;
    const resolvedJobId =
      result.status === "duplicate" ? result.canonicalJobId : result.jobId;
    const creatorUserId = Number(bullJob.data?.createdByUserId || bullJob.data?.ownerUserId);
    if (trackedJobId && resolvedJobId && Number.isInteger(creatorUserId) && creatorUserId > 0) {
      try {
        // scoped to the owner: a forged trackedJobId can never relink someone else's row
        await prisma.trackedJob.updateMany({
          where: { id: Number(trackedJobId), userId: creatorUserId },
          data: { engineJobId: BigInt(resolvedJobId) },
        });
      } catch (err) {
        console.warn(
          `[ingestWorker] could not link tracked_job=${trackedJobId} to engine job=${resolvedJobId}:`,
          err.message,
        );
      }
    }

    return result;
  },
  {
    connection,
    concurrency: Math.max(1, Number(process.env.INGEST_CONCURRENCY) || 2),
    removeOnComplete: true,
    removeOnFail: false,
  },
);

ingestWorker.on("completed", (job) => {
  console.info(`[ingestWorker] finalized job=${job.id}`);
});

ingestWorker.on("failed", (job, err) => {
  console.error(
    `[ingestWorker] job=${job?.id || "unknown"} failed attempt=${job?.attemptsMade || 0}: ${err.message}`,
  );
});

module.exports = ingestWorker;
