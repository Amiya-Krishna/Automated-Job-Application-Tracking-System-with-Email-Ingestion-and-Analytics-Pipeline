const router = require("express").Router();
const prisma = require("../lib/prisma");
const { visibleJobsWhere, isAdminRole } = require("../services/visibility");
const { classifyJobInformation } = require("../services/jobClassifier");

async function currentUserProfileId(userId) {
  if (!prisma.user_profile || typeof prisma.user_profile.findUnique !== "function") return null;
  const profile = await prisma.user_profile.findUnique({
    where: { user_id: userId },
    select: { id: true },
  });
  return profile?.id ?? null;
}

function normalizeSourceFilter(source) {
  const s = String(source || "").trim().toUpperCase();
  if (["MANUAL", "EMAIL", "BROWSER_EXTENSION", "DISCOVERY"].includes(s)) {
    return { type: "source_type", value: s };
  }
  const low = String(source || "").trim().toLowerCase();
  if (low) return { type: "source_name", value: low };
  return null;
}

function inferSourceType(job) {
  if (job.source_type) return job.source_type;
  const s = String(job.job_sources?.name || "").toLowerCase();
  if (s === "manual") return "MANUAL";
  if (s === "gmail") return "EMAIL";
  if (s === "extension") return "BROWSER_EXTENSION";
  return "DISCOVERY";
}

router.get("/", async (req, res) => {
  try {
    const {
      status,
      minScore,
      q,
      search,
      location,
      remoteType,
      experienceLevel,
      jobType,
      source,
      visibility,
      bookmarked,
      sort = "score",
      page = 1,
      pageSize = 25,
    } = req.query;

    const pageNum = Math.max(1, Number(page) || 1);
    const pageSizeNum = Math.min(100, Math.max(1, Number(pageSize) || 25));
    const admin = isAdminRole(req.user.role);
    const profileId = admin ? null : await currentUserProfileId(req.user.id);

    const matchScoresWhere = profileId
      ? { method: "tfidf", profile_id: profileId }
      : { method: "tfidf", profile_id: -1 };

    const andConditions = [visibleJobsWhere(req.user.id, req.user.role)];

    if (visibility === "GLOBAL" || visibility === "PRIVATE") {
      andConditions.push({ visibility });
    }

    if (bookmarked === "true" && prisma.savedJob && typeof prisma.savedJob.findMany === "function") {
      const savedRows = await prisma.savedJob.findMany({
        where: { userId: req.user.id },
        select: { jobId: true },
      });
      const savedIds = savedRows.map((s) => s.jobId);
      if (!savedIds.length) {
        return res.json({
          data: [],
          meta: { page: pageNum, pageSize: pageSizeNum, total: 0, hasProfile: Boolean(profileId) },
        });
      }
      andConditions.push({ id: { in: savedIds } });
    }

    const where = {
      AND: andConditions,
      status: status || { not: "duplicate" },
      ...(minScore &&
        profileId && {
          match_scores: {
            some: {
              score: { gte: Number(minScore) },
              method: "tfidf",
              profile_id: profileId,
            },
          },
        }),
    };

    const jobsRaw = await prisma.jobs.findMany({
      where,
      include: {
        companies: { select: { name: true } },
        job_sources: { select: { name: true, scope: true } },
        match_scores: {
          where: matchScoresWhere,
          select: { score: true, explanation: true },
        },
      },
      orderBy: { scraped_at: "desc" },
      take: 500,
    });

    // Apply search & rich attribute filters safely in JS on the already role/owner-scoped set
    // (keeps compatibility with both real Postgres and fakePrisma test helpers).
    const queryText = String(q || search || "").trim().toLowerCase();
    const locFilter = String(location || "").trim().toLowerCase();
    const remoteFilter = String(remoteType || "").trim().toLowerCase();
    const expFilter = String(experienceLevel || "").trim().toLowerCase();
    const typeFilter = String(jobType || "").trim().toLowerCase();
    const srcFilter = normalizeSourceFilter(source);

    let filtered = jobsRaw.filter((job) => {
      if (queryText) {
        const hay = `${job.title || ""} ${job.companies?.name || ""} ${job.description || ""}`.toLowerCase();
        if (!hay.includes(queryText)) return false;
      }
      if (locFilter && !String(job.location || "").toLowerCase().includes(locFilter)) return false;
      if (remoteFilter && String(job.remote_type || "").toLowerCase() !== remoteFilter) return false;
      if (expFilter && String(job.experience_level || "").toLowerCase() !== expFilter) return false;
      if (typeFilter && String(job.job_type || "").toLowerCase() !== typeFilter) return false;
      if (srcFilter) {
        if (srcFilter.type === "source_type") {
          if (inferSourceType(job) !== srcFilter.value) return false;
        } else {
          const sName = String(job.job_sources?.name || "").toLowerCase();
          const pName = String(job.platform || "").toLowerCase();
          if (sName !== srcFilter.value && pName !== srcFilter.value) return false;
        }
      }
      return true;
    });

    const bestScore = (job) =>
      job.match_scores?.length
        ? Math.max(...job.match_scores.map((m) => Number(m.score)))
        : -1;

    if (sort === "newest") {
      filtered.sort((a, b) => new Date(b.posted_at || b.scraped_at || 0) - new Date(a.posted_at || a.scraped_at || 0));
    } else if (sort === "oldest") {
      filtered.sort((a, b) => new Date(a.posted_at || a.scraped_at || 0) - new Date(b.posted_at || b.scraped_at || 0));
    } else {
      filtered.sort((a, b) => {
        const diff = bestScore(b) - bestScore(a);
        if (diff !== 0) return diff;
        return new Date(b.scraped_at || 0) - new Date(a.scraped_at || 0);
      });
    }

    const total = filtered.length;
    const skip = (pageNum - 1) * pageSizeNum;
    const pageJobs = filtered.slice(skip, skip + pageSizeNum);

    // Enrich with caller-specific bookmarks, application tracking, notes & reminders counts
    const jobIds = pageJobs.map((j) => j.id);
    const bookmarkedSet = new Set();
    const trackedMap = new Map();
    const notesCountMap = new Map();
    const remindersCountMap = new Map();

    if (!admin && jobIds.length) {
      if (prisma.savedJob && typeof prisma.savedJob.findMany === "function") {
        const saved = await prisma.savedJob.findMany({
          where: { userId: req.user.id, jobId: { in: jobIds } },
          select: { jobId: true },
        }).catch(() => []);
        for (const s of saved) bookmarkedSet.add(String(s.jobId));
      }
      if (prisma.trackedJob && typeof prisma.trackedJob.findMany === "function") {
        const tracked = await prisma.trackedJob.findMany({
          where: { userId: req.user.id, engineJobId: { in: jobIds }, deletedAt: null },
          select: { id: true, engineJobId: true, status: true, applicationDate: true, interviewDate: true },
        }).catch(() => []);
        for (const t of tracked) trackedMap.set(String(t.engineJobId), t);
      }
      if (prisma.jobNote && typeof prisma.jobNote.findMany === "function") {
        const notes = await prisma.jobNote.findMany({
          where: { userId: req.user.id, jobId: { in: jobIds } },
          select: { jobId: true },
        }).catch(() => []);
        for (const n of notes) notesCountMap.set(String(n.jobId), (notesCountMap.get(String(n.jobId)) || 0) + 1);
      }
      if (prisma.jobReminder && typeof prisma.jobReminder.findMany === "function") {
        const reminders = await prisma.jobReminder.findMany({
          where: { userId: req.user.id, jobId: { in: jobIds }, completedAt: null },
          select: { jobId: true },
        }).catch(() => []);
        for (const r of reminders) remindersCountMap.set(String(r.jobId), (remindersCountMap.get(String(r.jobId)) || 0) + 1);
      }
    }

    const enriched = pageJobs.map((j) => {
      const idStr = String(j.id);
      const vis = j.visibility || (j.owner_user_id ? "PRIVATE" : "GLOBAL");
      const role = j.created_by_role || (j.owner_user_id ? "USER" : "ADMIN");
      const classified = classifyJobInformation({
        title: j.title,
        company: j.companies?.name,
        location: j.location,
        remoteType: j.remote_type,
        salaryText: j.salary_text,
        jobType: j.job_type,
        experienceLevel: j.experience_level,
        skills: j.skills,
        description: j.description,
        structuredDetails: j.structured_details,
        applicationDeadline: j.application_deadline,
      });
      return {
        ...j,
        skills: classified.skills,
        workArrangement: classified.workArrangement,
        compensation: classified.compensation,
        employmentType: classified.employmentType,
        applicationDeadline: classified.applicationDeadline,
        structuredDetails: classified.structuredDetails,
        visibility: vis,
        createdByRole: role,
        sourceType: inferSourceType(j),
        isOwner: j.owner_user_id === req.user.id || j.created_by_user_id === req.user.id,
        isBookmarked: bookmarkedSet.has(idStr),
        trackedJob: trackedMap.get(idStr) || null,
        notesCount: notesCountMap.get(idStr) || 0,
        remindersCount: remindersCountMap.get(idStr) || 0,
      };
    });

    res.json({
      data: enriched,
      meta: {
        page: pageNum,
        pageSize: pageSizeNum,
        total,
        hasProfile: Boolean(profileId),
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(404).json({ message: "Job not found" });
    }

    const admin = isAdminRole(req.user.role);
    const profileId = admin ? null : await currentUserProfileId(req.user.id);
    const matchScoresWhere = profileId
      ? { method: "tfidf", profile_id: profileId }
      : { method: "tfidf", profile_id: -1 };

    const job = await prisma.jobs.findFirst({
      where: {
        AND: [{ id }, visibleJobsWhere(req.user.id, req.user.role)],
      },
      include: {
        companies: { select: { name: true } },
        job_sources: { select: { name: true, scope: true } },
        match_scores: {
          where: matchScoresWhere,
          select: { score: true, explanation: true },
        },
      },
    });

    if (!job) {
      return res.status(404).json({ message: "Job not found" });
    }

    let isBookmarked = false;
    let trackedJob = null;
    let notes = [];
    let reminders = [];

    if (!admin) {
      if (prisma.savedJob && typeof prisma.savedJob.findFirst === "function") {
        isBookmarked = Boolean(await prisma.savedJob.findFirst({ where: { userId: req.user.id, jobId: job.id }, select: { id: true } }).catch(() => null));
      }
      if (prisma.trackedJob && typeof prisma.trackedJob.findFirst === "function") {
        trackedJob = await prisma.trackedJob.findFirst({ where: { userId: req.user.id, engineJobId: job.id, deletedAt: null } }).catch(() => null);
      }
      if (prisma.jobNote && typeof prisma.jobNote.findMany === "function") {
        notes = await prisma.jobNote.findMany({ where: { userId: req.user.id, jobId: job.id }, orderBy: { updatedAt: "desc" } }).catch(() => []);
      }
      if (prisma.jobReminder && typeof prisma.jobReminder.findMany === "function") {
        reminders = await prisma.jobReminder.findMany({ where: { userId: req.user.id, jobId: job.id }, orderBy: { dueAt: "asc" } }).catch(() => []);
      }
    }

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

    res.json({
      data: {
        ...job,
        skills: classified.skills,
        workArrangement: classified.workArrangement,
        compensation: classified.compensation,
        employmentType: classified.employmentType,
        applicationDeadline: classified.applicationDeadline,
        structuredDetails: classified.structuredDetails,
        visibility: job.visibility || (job.owner_user_id ? "PRIVATE" : "GLOBAL"),
        createdByRole: job.created_by_role || (job.owner_user_id ? "USER" : "ADMIN"),
        sourceType: inferSourceType(job),
        isOwner: job.owner_user_id === req.user.id || job.created_by_user_id === req.user.id,
        isBookmarked,
        trackedJob,
        notes,
        reminders,
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
