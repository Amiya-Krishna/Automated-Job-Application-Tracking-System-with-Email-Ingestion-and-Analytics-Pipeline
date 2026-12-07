const router = require("express").Router();
const prisma = require("../lib/prisma");
const { visibleJobsWhere, isAdminRole } = require("../services/visibility");
const { classifyJobInformation } = require("../services/jobClassifier");

const parseId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// GET /api/bookmarks -> current user's bookmarked jobs (filtered by visibility too)
router.get("/", async (req, res) => {
  try {
    if (isAdminRole(req.user.role)) {
      return res.json({ data: [] });
    }
    const savedRows = await prisma.savedJob.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    if (!savedRows.length) {
      return res.json({ data: [] });
    }

    const jobIds = savedRows.map((r) => r.jobId);
    const [visibleJobs, trackedRows] = await Promise.all([
      prisma.jobs.findMany({
        where: {
          AND: [
            { id: { in: jobIds } },
            visibleJobsWhere(req.user.id, req.user.role),
            { status: { not: "duplicate" } },
          ],
        },
        include: {
          companies: { select: { name: true } },
          job_sources: { select: { name: true, scope: true } },
        },
      }),
      prisma.trackedJob.findMany({
        where: { userId: req.user.id, engineJobId: { in: jobIds }, deletedAt: null },
        select: { id: true, engineJobId: true, status: true, applicationDate: true, interviewDate: true },
      }).catch(() => []),
    ]);

    const jobById = new Map(visibleJobs.map((j) => [String(j.id), j]));
    const trackedMap = new Map(trackedRows.map((t) => [String(t.engineJobId), t]));

    const data = [];
    for (const r of savedRows) {
      const job = jobById.get(String(r.jobId));
      if (!job) continue;
      const classified = classifyJobInformation({
        title: job.title,
        company: job.companies?.name,
        location: job.location,
        remoteType: job.remote_type,
        salaryText: job.salary_text,
        jobType: job.job_type,
        experienceLevel: job.experience_level,
        skills: job.skills,
        description: job.description,
        structuredDetails: job.structured_details,
        applicationDeadline: job.application_deadline,
      });
      data.push({
        bookmarkId: r.id,
        savedAt: r.createdAt,
        jobId: Number(r.jobId),
        ...job,
        skills: classified.skills,
        workArrangement: classified.workArrangement,
        compensation: classified.compensation,
        employmentType: classified.employmentType,
        applicationDeadline: classified.applicationDeadline,
        structuredDetails: classified.structuredDetails,
        visibility: job.visibility || (job.owner_user_id ? "PRIVATE" : "GLOBAL"),
        createdByRole: job.created_by_role || (job.owner_user_id ? "USER" : "ADMIN"),
        isBookmarked: true,
        trackedJob: trackedMap.get(String(r.jobId)) || null,
      });
    }

    res.json({ data });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/bookmarks/:jobId -> save a visible job for THIS user only
router.post("/:jobId", async (req, res) => {
  try {
    if (isAdminRole(req.user.role)) {
      return res.status(403).json({ message: "Bookmarks are only available for user accounts." });
    }
    const jobId = parseId(req.params.jobId);
    if (!jobId) return res.status(400).json({ message: "Invalid job id" });

    const job = await prisma.jobs.findFirst({
      where: { AND: [{ id: BigInt(jobId) }, visibleJobsWhere(req.user.id, req.user.role)] },
      select: { id: true },
    });
    if (!job) return res.status(404).json({ message: "Job not found" });

    const existing = await prisma.savedJob.findFirst({
      where: { userId: req.user.id, jobId: BigInt(jobId) },
    });
    if (existing) {
      return res.status(200).json({ data: { id: existing.id, jobId, savedAt: existing.createdAt }, alreadySaved: true });
    }

    const created = await prisma.savedJob.create({
      data: { userId: req.user.id, jobId: BigInt(jobId) },
    });
    res.status(201).json({ data: { id: created.id, jobId, savedAt: created.createdAt }, alreadySaved: false });
  } catch (err) {
    if (err && err.code === "P2002") {
      return res.status(200).json({ data: { jobId: Number(req.params.jobId) }, alreadySaved: true });
    }
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/bookmarks/:jobId -> remove THIS user's bookmark only
router.delete("/:jobId", async (req, res) => {
  try {
    const jobId = parseId(req.params.jobId);
    if (!jobId) return res.status(400).json({ message: "Invalid job id" });

    const result = await prisma.savedJob.deleteMany({
      where: { userId: req.user.id, jobId: BigInt(jobId) },
    });
    if (result.count === 0) {
      return res.status(404).json({ message: "Bookmark not found" });
    }
    res.json({ message: "Removed from saved jobs" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
