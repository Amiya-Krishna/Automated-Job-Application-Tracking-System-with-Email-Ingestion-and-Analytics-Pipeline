// Bridges the tracker (TrackedJob) or direct admin/user capture into the engine
// `jobs` table so visibility, dedup, and matching operate consistently across
// manual, email, and browser extension ingestion paths.

const { ingestQueue, isQueueReady } = require("../queue");
const queueUsable = (q) => (typeof isQueueReady === "function" ? isQueueReady(q) : Boolean(q && (!q.opts?.connection || q.opts.connection.status === "ready")));
const { contentHash } = require("./textUtils");
const { resolveJobOwnership, isAdminRole } = require("./visibility");
const prisma = require("../lib/prisma");

function hasEnoughDataToBridge(trackedJob) {
  return Boolean(trackedJob && trackedJob.company && trackedJob.role);
}

/**
 * Enqueues (or synchronously ingests when Redis is offline / admin-created) a job into
 * the canonical `jobs` table with strict role-based ownership & visibility.
 */
async function bridgeTrackedJobToEngine(trackedJob, { role = "user", forceSync = false } = {}) {
  if (!hasEnoughDataToBridge(trackedJob)) return null;
  // Applied from an existing catalog row: never copy it into a second engine row.
  if (trackedJob.engineJobId) return null;
  if (!trackedJob.userId) return null;

  const ownership = resolveJobOwnership({
    userId: trackedJob.userId,
    role,
    sourceName: trackedJob.sourceName,
    platform: trackedJob.platform,
    isDiscovery: false,
  });

  const payload = {
    title: trackedJob.role,
    company: trackedJob.company,
    description: trackedJob.description || "",
    location: trackedJob.location || null,
    remoteType: trackedJob.remoteType || null,
    experienceLevel: trackedJob.experienceLevel || null,
    jobType: trackedJob.jobType || null,
    salaryText: trackedJob.salaryText || null,
    skills: trackedJob.skills || [],
    structuredDetails: trackedJob.structuredDetails || null,
    applicationDeadline: trackedJob.applicationDeadline || null,
    sourceName: ownership.sourceName,
    sourceType: ownership.sourceType,
    platform: ownership.platform,
    sourceUrl:
      trackedJob.sourceUrl ||
      `internal://manual-tracked-job/${trackedJob.id}`,
    externalJobId: trackedJob.externalJobId || (isAdminRole(role) ? null : `tracked-job-${trackedJob.id}`),
    postedAt: null,
    trackedJobId: trackedJob.id,
    ownerUserId: ownership.ownerUserId,
    createdByUserId: ownership.createdByUserId,
    createdByRole: ownership.createdByRole,
    visibility: ownership.visibility,
  };

  if (!forceSync && queueUsable(ingestQueue)) {
    const jobId = `ingest:${ownership.sourceName}:u${trackedJob.userId}:tracked-${trackedJob.id}:${contentHash(payload)}`;
    return ingestQueue.add("ingest", payload, {
      jobId,
      attempts: 5,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: true,
      removeOnFail: false,
    });
  }

  // Synchronous fallback when Redis is offline or immediate visibility is needed (e.g. admin creation).
  const { ingestJob } = require("./ingestionService");
  const result = await ingestJob(payload);
  const resolvedJobId = result.status === "duplicate" ? result.canonicalJobId : result.jobId;
  if (trackedJob.id && resolvedJobId && prisma?.trackedJob?.updateMany) {
    try {
      await prisma.trackedJob.updateMany({
        where: { id: Number(trackedJob.id), userId: Number(trackedJob.userId) },
        data: { engineJobId: BigInt(resolvedJobId) },
      });
    } catch (err) {
      console.warn("[engineBridge] could not link trackedJob:", err?.message);
    }
  }
  return { id: `sync-${resolvedJobId || "ok"}`, result };
}

module.exports = { bridgeTrackedJobToEngine, hasEnoughDataToBridge };
