const router = require("express").Router();
const auth = require("../middleware/authMiddleware");
const requireAdmin = require("../middleware/requireAdmin");
const prisma = require("../lib/prisma");
const { scrapeQueue, isQueueReady } = require("../queue");
const { allowAction } = require("../services/rateLimiter");
const { ADAPTERS } = require("../services/jobDiscovery");
const { parsePositiveInt } = require("../services/jobHistoryService");
const {
  deleteDiscoveryRun,
  DiscoveryRunActionError,
} = require("../services/discoveryRunCleanupService");

const queueUsable = (q) => (
  typeof isQueueReady === "function"
    ? isQueueReady(q)
    : Boolean(q && (!q.opts?.connection || q.opts.connection.status === "ready"))
);

const VALID_SOURCES = Object.keys(ADAPTERS); // linkedin, indeed, remotive, naukri, internshala, wellfound, unstop
// (Mounted behind auth + requireAdmin in server.js: every route in this file is admin-only.)
const MAX_RUNS_PER_HOUR = 6;
const MAX_LIMIT_PER_SOURCE = 50;

// GET /api/scrape/platforms — the sources a discovery run can use (drives the admin UI).
router.get("/platforms", (req, res) => {
  res.json({ data: VALID_SOURCES });
});

// POST /api/scrape/run — trigger a discovery run for the given query.
router.post("/run", auth, async (req, res) => {
  try {
    const { query, location, sources, limit } = req.body || {};

    if (!query || typeof query !== "string" || !query.trim()) {
      return res.status(400).json({ message: "query is required" });
    }
    if (query.length > 255) {
      return res.status(400).json({ message: "query must be under 255 characters" });
    }

    const requestedSources = Array.isArray(sources) && sources.length ? sources : VALID_SOURCES;
    const invalidSources = requestedSources.filter((s) => !VALID_SOURCES.includes(s));
    if (invalidSources.length) {
      return res.status(400).json({
        message: `Unknown source(s): ${invalidSources.join(", ")}. Valid sources: ${VALID_SOURCES.join(", ")}`,
      });
    }

    const parsedLimit = Number(limit) || 25;
    if (parsedLimit < 1 || parsedLimit > MAX_LIMIT_PER_SOURCE) {
      return res.status(400).json({
        message: `limit must be between 1 and ${MAX_LIMIT_PER_SOURCE}`,
      });
    }

    if (!scrapeQueue || (scrapeQueue.opts?.connection && !queueUsable(scrapeQueue))) {
      return res.status(503).json({
        message: "Discovery queue is temporarily unavailable. Please try again shortly.",
        code: "queue_unavailable",
      });
    }

    let allowed;
    try {
      allowed = await allowAction(
        `ratelimit:scrape:user:${req.user.id}`,
        MAX_RUNS_PER_HOUR,
        3600,
      );
    } catch {
      return res.status(503).json({
        message: "Discovery queue is temporarily unavailable. Please try again shortly.",
        code: "queue_unavailable",
      });
    }
    if (!allowed) {
      return res.status(429).json({
        message: `You can trigger at most ${MAX_RUNS_PER_HOUR} discovery runs per hour. Try again later.`,
      });
    }

    const scrapeRun = await prisma.scrapeRun.create({
      data: {
        userId: req.user.id,
        query: query.trim(),
        location: location?.trim() || null,
        sources: requestedSources,
        limitPerSource: parsedLimit,
        status: "queued",
      },
    });

    // Enqueue and return immediately — the scrape worker does the actual
    // adapter calls + ingestion off the request thread.
    let bullJob;
    try {
      bullJob = await scrapeQueue.add(
        "discover",
        {
          scrapeRunId: scrapeRun.id,
          query: query.trim(),
          location: location?.trim() || null,
          sources: requestedSources,
          limit: parsedLimit,
        },
        {
          jobId: `scrape-run-${scrapeRun.id}`,
          attempts: 2,
          backoff: { type: "exponential", delay: 5000 },
          removeOnComplete: true,
          removeOnFail: false,
        },
      );
    } catch (enqueueErr) {
      await prisma.scrapeRun
        .update({
          where: { id: scrapeRun.id },
          data: {
            status: "failed",
            results: {
              error: {
                status: "error",
                errorCategory: "queue_enqueue_failed",
                message: "Could not enqueue discovery run; please retry.",
                found: 0,
                ingested: 0,
                discoveredCount: 0,
                importedCount: 0,
              },
            },
            finishedAt: new Date(),
          },
        })
        .catch(() => {});
      console.error("[scrapeRoutes] queue enqueue failed:", enqueueErr?.message || enqueueErr);
      return res.status(503).json({
        message: "Failed to enqueue discovery run. Please try again.",
        code: "queue_enqueue_failed",
      });
    }

    try {
      await prisma.scrapeRun.update({
        where: { id: scrapeRun.id },
        data: { bullJobId: String(bullJob.id) },
      });
    } catch (persistErr) {
      // Deterministic jobId (`scrape-run-${scrapeRun.id}`) is already enqueued in Redis;
      // logging without failing preserves 202 and avoids duplicate admin re-triggers.
      console.warn(
        `[scrapeRoutes] could not persist bullJobId for run=${scrapeRun.id}:`,
        persistErr?.code || persistErr?.message || persistErr,
      );
    }

    res.status(202).json({
      status: "queued",
      runId: scrapeRun.id,
      sources: requestedSources,
    });
  } catch (err) {
    console.error("[scrapeRoutes]", err);
    res.status(500).json({ message: err.message });
  }
});

// GET /api/scrape/runs/:id — poll run status.
//
// Fix for a production bug: this is a live-status polling endpoint (the
// frontend hits it every 2s while a run is queued/running — see
// client/src/pages/JobDiscovery.jsx's pollRun()), but Express's default
// `res.json()` computes a weak ETag from the response body and honors any
// `If-None-Match` a client sends, replying 304 with an EMPTY body whenever
// the body is byte-identical to what that ETag represents. axios's default
// `validateStatus` only treats 2xx as success, so if a 304 ever reaches it
// directly (rather than being transparently absorbed into a 200 by a
// browser's HTTP cache), the request promise REJECTS with
// `err.response.status === 304`, hits pollRun()'s catch block, and
// PERMANENTLY clearInterval()s the poll loop — the UI then freezes on
// whatever status it last saw, exactly matching "stale run status/results
// remain visible." (Verified directly: a plain axios client, given the
// same route shape, does reject on a raw 304 with
// "Request failed with status code 304".)
//
// Fix: mark this one response `Cache-Control: no-store` (so a
// spec-compliant browser never stores it and therefore never sends
// `If-None-Match` for it again) AND bypass Express's `res.json()`/`send()`
// machinery for this route specifically, so no ETag is generated here at
// all — closing the 304 path completely regardless of what conditional
// header any client, proxy, or cache might still send. Response shape,
// status codes, and every other route are unchanged; this doesn't touch
// caching anywhere else in the API.
router.get("/runs/:id", auth, requireAdmin, async (req, res) => {
  try {
    const runId = parsePositiveInt(req.params.id);
    if (!runId) return res.status(400).json({ message: "Invalid run id" });

    const run = await prisma.scrapeRun.findFirst({
      where: { id: runId, userId: req.user.id },
    });
    if (!run) return res.status(404).json({ message: "Run not found" });
    res.set("Cache-Control", "no-store");
    res.status(200).type("application/json").end(JSON.stringify({ data: run }));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/scrape/runs — recent run history for the dashboard control.
router.get("/runs", auth, requireAdmin, async (req, res) => {
  try {
    const runs = await prisma.scrapeRun.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    res.json({ data: runs });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/scrape/runs/:id — permanently remove an admin's own
// discovery-run history entry.
//
// `scrape_runs` has no downstream foreign-key references (`jobs`,
// `tracked_jobs`, `applications`, and `analytics_daily` never point to it),
// so permanently deleting a run never deletes imported jobs or user data.
router.delete("/runs/:id", auth, requireAdmin, async (req, res) => {
  try {
    const data = await deleteDiscoveryRun({
      runId: req.params.id,
      userId: req.user.id,
      isAdmin: req.user.role === "admin",
    });
    res.json({ message: "Run removed", data });
  } catch (err) {
    if (err instanceof DiscoveryRunActionError) {
      return res.status(err.status).json({ message: err.message, code: err.code });
    }
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
