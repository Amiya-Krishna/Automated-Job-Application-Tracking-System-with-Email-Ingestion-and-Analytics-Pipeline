const router = require("express").Router();
const { ingestQueue, isQueueReady } = require("../queue");
const queueUsable = (q) => (typeof isQueueReady === "function" ? isQueueReady(q) : Boolean(q && (!q.opts?.connection || q.opts.connection.status === "ready")));
const { contentHash } = require("../services/textUtils");
const { resolveJobOwnership, isAdminRole } = require("../services/visibility");

// Capture entrypoint (browser-extension / email ingestion). Mounted behind `auth`,
// so identity and role are ALWAYS derived from the authenticated database account
// (`req.user.id`, `req.user.role`) — never trusted from request body fields:
//  - ADMIN -> createdByRole='ADMIN', visibility='GLOBAL', ownerUserId=null
//  - USER  -> createdByRole='USER',  visibility='PRIVATE', ownerUserId=req.user.id
router.post("/", async (req, res) => {
  try {
    const {
      title,
      company,
      description,
      location,
      remoteType,
      experienceLevel,
      jobType,
      salaryText,
      skills,
      sourceName,
      platform,
      sourceUrl,
      externalJobId,
      postedAt,
    } = req.body || {};
    if (!title || !company || !description || !sourceName || !sourceUrl) {
      return res
        .status(400)
        .json({
          message:
            "title, company, description, sourceName, sourceUrl are required",
        });
    }

    const normalizedSourceInput = String(sourceName).toLowerCase() === "gmail" ? "gmail" : "extension";
    const ownership = resolveJobOwnership({
      userId: req.user.id,
      role: req.user.role,
      sourceName: normalizedSourceInput === "gmail" ? "gmail" : "extension",
      platform: platform || (normalizedSourceInput === "gmail" ? null : sourceName),
      isDiscovery: false,
    });

    const payload = {
      title,
      company,
      description,
      location,
      remoteType,
      experienceLevel,
      jobType,
      salaryText,
      skills,
      sourceName: ownership.sourceName,
      sourceType: ownership.sourceType,
      platform: ownership.platform,
      ownerUserId: ownership.ownerUserId,
      createdByUserId: ownership.createdByUserId,
      createdByRole: ownership.createdByRole,
      visibility: ownership.visibility,
      sourceUrl,
      externalJobId,
      postedAt,
    };

    if (queueUsable(ingestQueue)) {
      const scopeTag = isAdminRole(req.user.role) ? "global" : `u${req.user.id}`;
      const jobId = externalJobId
        ? `ingest:${ownership.sourceName}:${scopeTag}:${externalJobId}`
        : `ingest:${ownership.sourceName}:${scopeTag}:${contentHash(payload)}`;

      const job = await ingestQueue.add("ingest", payload, {
        jobId,
        attempts: 5,
        backoff: { type: "exponential", delay: 2000 },
        removeOnComplete: true,
        removeOnFail: false,
      });

      return res.status(202).json({
        status: "queued",
        queue: "ingest",
        jobId: job.id,
        visibility: ownership.visibility,
        createdByRole: ownership.createdByRole,
      });
    }

    const { ingestJob } = require("../services/ingestionService");
    const result = await ingestJob(payload);
    return res.status(201).json({
      status: result.status,
      jobId: result.jobId || result.canonicalJobId,
      visibility: ownership.visibility,
      createdByRole: ownership.createdByRole,
    });
  } catch (err) {
    console.error("[ingestRoutes]", err);
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
