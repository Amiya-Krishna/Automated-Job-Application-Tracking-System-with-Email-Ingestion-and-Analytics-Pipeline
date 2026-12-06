const router = require("express").Router();
const requireAdmin = require("../middleware/requireAdmin");
const {
  JobActionError,
  getJobHistory,
  softDeleteJob,
  bulkSoftDeleteJobs,
  restoreSoftDeletedJob,
  permanentlyDeleteJob,
} = require("../services/jobHistoryService");
const { purgeExpiredDeletedJobs } = require("../services/deletedJobCleanupService");

function sendActionError(res, err) {
  if (err instanceof JobActionError) {
    return res.status(err.status).json({
      message: err.message,
      code: err.code,
    });
  }
  console.error("[jobHistoryRoutes] unexpected error:", err?.message || err);
  return res.status(500).json({ message: "Could not complete job operation" });
}

// GET /api/jobs/history -> chronological year/month grouped history & role-scoped stats
router.get("/", async (req, res) => {
  try {
    const result = await getJobHistory({
      userId: req.user.id,
      role: req.user.role,
      search: req.query.search,
      q: req.query.q,
      year: req.query.year,
      month: req.query.month,
      visibility: req.query.visibility,
      ownerId: req.query.ownerId,
      sourceType: req.query.sourceType,
      sort: req.query.sort,
      onlyDeleted: req.query.onlyDeleted,
      page: req.query.page,
      pageSize: req.query.pageSize,
    });
    res.json(result);
  } catch (err) {
    sendActionError(res, err);
  }
});

// GET /api/jobs/history/stats -> role-scoped statistics summary
router.get("/stats", async (req, res) => {
  try {
    const result = await getJobHistory({
      userId: req.user.id,
      role: req.user.role,
      page: 1,
      pageSize: 1,
    });
    res.json({ data: result.stats, facets: result.facets });
  } catch (err) {
    sendActionError(res, err);
  }
});

// POST /api/jobs/history/bulk-delete -> individually authorized bulk soft-delete
router.post("/bulk-delete", async (req, res) => {
  try {
    const body = req.body || {};
    const result = await bulkSoftDeleteJobs({
      ids: body.ids,
      actor: { id: req.user.id, role: req.user.role },
      reason: body.reason,
    });

    // If every single item was rejected for authorization (and none succeeded), return 403.
    if (
      result.deleted.length === 0 &&
      result.failed.length > 0 &&
      result.failed.every((f) => f.status === 403)
    ) {
      return res.status(403).json({
        message: "You do not have permission to delete the selected jobs",
        code: "forbidden_job_delete",
        ...result,
      });
    }

    res.json({
      message:
        result.deleted.length > 0
          ? `Deleted ${result.deleted.length} job${result.deleted.length === 1 ? "" : "s"}`
          : "No jobs deleted",
      ...result,
    });
  } catch (err) {
    sendActionError(res, err);
  }
});

// POST /api/jobs/history/cleanup -> admin-only manual trigger for 30-day expired deletion cleanup
router.post("/cleanup", requireAdmin, async (req, res) => {
  try {
    const result = await purgeExpiredDeletedJobs();
    if (!result.ok) {
      return res.status(500).json({ message: "Deleted job cleanup failed" });
    }
    res.json({ message: "Deleted job cleanup completed", data: result });
  } catch (err) {
    sendActionError(res, err);
  }
});

// POST /api/jobs/history/:id/restore -> RBAC + ownership recovery for soft-deleted jobs
router.post("/:id/restore", async (req, res) => {
  try {
    const data = await restoreSoftDeletedJob({
      jobId: req.params.id,
      actor: { id: req.user.id, role: req.user.role },
    });
    res.json({ message: "Job restored", data });
  } catch (err) {
    sendActionError(res, err);
  }
});

// DELETE /api/jobs/history/:id/permanent -> strict RBAC + ownership permanent deletion from Deleted Jobs
router.delete("/:id/permanent", async (req, res) => {
  try {
    const data = await permanentlyDeleteJob({
      jobId: req.params.id,
      actor: { id: req.user.id, role: req.user.role },
    });
    res.json({ message: "Job permanently deleted", data });
  } catch (err) {
    sendActionError(res, err);
  }
});

// DELETE /api/jobs/history/:id -> strict server-side RBAC + ownership soft delete
router.delete("/:id", async (req, res) => {
  try {
    const data = await softDeleteJob({
      jobId: req.params.id,
      actor: { id: req.user.id, role: req.user.role },
      reason: req.body?.reason,
    });
    res.json({ message: "Job deleted", data });
  } catch (err) {
    sendActionError(res, err);
  }
});

module.exports = router;
