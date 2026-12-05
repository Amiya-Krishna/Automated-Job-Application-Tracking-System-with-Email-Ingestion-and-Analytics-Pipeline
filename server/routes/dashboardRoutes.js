const router = require("express").Router();
const prisma = require("../lib/prisma");
const { visibleJobsWhere } = require("../services/visibility");

const safeCall = async (fn, fallback) => {
  try { return await fn(); } catch { return fallback; }
};

// GET /api/dashboard/summary -> User Panel personalized overview respecting visibility & isolation
router.get("/summary", async (req, res) => {
  try {
    const userId = req.user.id;
    const now = new Date();
    const visWhere = visibleJobsWhere(userId, "user");

    const profile = await safeCall(
      () => prisma.user_profile.findUnique({ where: { user_id: userId }, select: { id: true } }),
      null,
    );

    const [
      totalVisibleJobs,
      adminGlobalJobsCount,
      bookmarkedCount,
      trackedJobs,
      userEngineManualCount,
      userEngineEmailCount,
      userEngineExtensionCount,
      recentVisibleJobsRaw,
      upcomingReminders,
      overdueReminders,
      recentHistory,
      totalMatchedJobs,
    ] = await Promise.all([
      safeCall(() => prisma.jobs.count({ where: { AND: [visWhere, { status: { not: "duplicate" } }] } }), 0),
      safeCall(() => prisma.jobs.count({ where: { visibility: "GLOBAL", owner_user_id: null, deleted_at: null, status: { not: "duplicate" } } }), 0),
      safeCall(async () => {
        const savedRows = await prisma.savedJob.findMany({
          where: { userId },
          select: { jobId: true },
        });
        if (!savedRows.length) return 0;
        return prisma.jobs.count({
          where: {
            AND: [
              { id: { in: savedRows.map((s) => s.jobId) } },
              visWhere,
              { status: { not: "duplicate" } },
            ],
          },
        });
      }, 0),
      safeCall(() => prisma.trackedJob.findMany({
        where: { userId, deletedAt: null },
        orderBy: { applicationDate: "desc" },
      }), []),
      safeCall(() => prisma.jobs.count({ where: { owner_user_id: userId, deleted_at: null, source_type: "MANUAL", status: { not: "duplicate" } } }), 0),
      safeCall(() => prisma.jobs.count({ where: { owner_user_id: userId, deleted_at: null, source_type: "EMAIL", status: { not: "duplicate" } } }), 0),
      safeCall(() => prisma.jobs.count({ where: { owner_user_id: userId, deleted_at: null, source_type: "BROWSER_EXTENSION", status: { not: "duplicate" } } }), 0),
      safeCall(() => prisma.jobs.findMany({
        where: { AND: [visWhere, { status: { not: "duplicate" } }] },
        include: {
          companies: { select: { name: true } },
          job_sources: { select: { name: true } },
          ...(profile ? { match_scores: { where: { method: "tfidf", profile_id: profile.id }, select: { score: true } } } : {}),
        },
        orderBy: { scraped_at: "desc" },
        take: 6,
      }), []),
      safeCall(() => prisma.jobReminder.findMany({
        where: { userId, completedAt: null, dueAt: { gte: now } },
        include: {
          job: { select: { id: true, title: true, companies: { select: { name: true } } } },
          trackedJob: { select: { id: true, role: true, company: true } },
        },
        orderBy: { dueAt: "asc" },
        take: 6,
      }), []),
      safeCall(() => prisma.jobReminder.findMany({
        where: { userId, completedAt: null, dueAt: { lt: now } },
        include: {
          job: { select: { id: true, title: true, companies: { select: { name: true } } } },
          trackedJob: { select: { id: true, role: true, company: true } },
        },
        orderBy: { dueAt: "asc" },
        take: 6,
      }), []),
      safeCall(() => prisma.applicationHistory.findMany({
        where: { userId },
        include: { trackedJob: { select: { id: true, role: true, company: true } } },
        orderBy: { changedAt: "desc" },
        take: 8,
      }), []),
      profile
        ? safeCall(() => prisma.match_scores.count({
            where: {
              profile_id: profile.id,
              method: "tfidf",
              score: { gte: 70 },
              jobs: visWhere,
            },
          }), 0)
        : Promise.resolve(0),
    ]);

    const unbridgedManual = trackedJobs.filter((t) => !t.engineJobId && (!t.sourceName || t.sourceName === "manual")).length;
    const unbridgedEmail = trackedJobs.filter((t) => !t.engineJobId && t.sourceName === "gmail").length;
    const unbridgedExt = trackedJobs.filter((t) => !t.engineJobId && t.sourceName === "extension").length;

    const statusLower = (s) => String(s || "applied").toLowerCase();
    const pipeline = {
      total: trackedJobs.length,
      interested: trackedJobs.filter((t) => statusLower(t.status) === "interested").length,
      applied: trackedJobs.filter((t) => statusLower(t.status) === "applied").length,
      interview: trackedJobs.filter((t) => ["interview", "interview scheduled"].includes(statusLower(t.status))).length,
      assessment: trackedJobs.filter((t) => statusLower(t.status) === "assessment").length,
      offer: trackedJobs.filter((t) => ["offer", "offer received"].includes(statusLower(t.status))).length,
      rejected: trackedJobs.filter((t) => statusLower(t.status) === "rejected").length,
      withdrawn: trackedJobs.filter((t) => statusLower(t.status) === "withdrawn").length,
    };

    const bookmarkedIds = new Set(
      (await safeCall(
        () => prisma.savedJob.findMany({
          where: { userId, jobId: { in: recentVisibleJobsRaw.map((j) => j.id) } },
          select: { jobId: true },
        }),
        [],
      )).map((s) => String(s.jobId)),
    );

    const recentVisibleJobs = recentVisibleJobsRaw.map((j) => ({
      id: Number(j.id),
      title: j.title,
      company: j.companies?.name || "Unknown company",
      location: j.location || null,
      remoteType: j.remote_type || null,
      salaryText: j.salary_text || null,
      visibility: j.visibility || (j.owner_user_id ? "PRIVATE" : "GLOBAL"),
      createdByRole: j.created_by_role || (j.owner_user_id ? "USER" : "ADMIN"),
      sourceType: j.source_type || "DISCOVERY",
      sourceName: j.job_sources?.name || null,
      matchScore: j.match_scores?.[0]?.score != null ? Number(j.match_scores[0].score) : null,
      isBookmarked: bookmarkedIds.has(String(j.id)),
      postedAt: j.posted_at || j.scraped_at,
    }));

    const personalActivity = recentHistory.length
      ? recentHistory.map((h) => ({
          id: h.id,
          title: `${h.trackedJob?.role || "Application"} at ${h.trackedJob?.company || "Company"}`,
          detail: h.fromStatus ? `${h.fromStatus} → ${h.toStatus}` : `Tracked as ${h.toStatus}`,
          note: h.note || null,
          at: h.changedAt,
        }))
      : trackedJobs.slice(0, 6).map((t) => ({
          id: t.id,
          title: `${t.role} at ${t.company}`,
          detail: `Status: ${t.status || "Applied"}`,
          note: t.notes || null,
          at: t.updatedAt || t.createdAt || t.applicationDate,
        }));

    res.json({
      data: {
        totalVisibleJobs,
        totalMatchedJobs,
        adminGlobalJobsCount,
        bookmarkedCount,
        manualJobsCount: userEngineManualCount + unbridgedManual,
        emailJobsCount: userEngineEmailCount + unbridgedEmail,
        extensionJobsCount: userEngineExtensionCount + unbridgedExt,
        pipeline,
        recentVisibleJobs,
        recentTrackedApplications: trackedJobs.slice(0, 6),
        upcomingReminders,
        overdueReminders,
        personalActivity,
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
