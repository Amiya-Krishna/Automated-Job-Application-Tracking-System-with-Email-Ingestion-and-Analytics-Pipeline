const router = require("express").Router();
const crypto = require("crypto");
const auth = require("../middleware/authMiddleware");
const prisma = require("../lib/prisma");
const { bridgeTrackedJobToEngine } = require("../services/engineBridge");
const { getAppliedJobsForUser } = require("../services/appliedJobsService");
const { normalizeJobUrl } = require("../services/jobUrl");
const { resolveJobOwnership, isAdminRole, visibleJobsWhere } = require("../services/visibility");
const { ensureCompany } = require("../services/companyService");
const { logSystemActivity } = require("../services/systemActivityService");
const { softDeleteJob, writeDeletionAudit, runInTx, JobActionError } = require("../services/jobHistoryService");
const { runScheduledCleanupPass } = require("../services/deletedJobCleanupService");
const { parseSafeDate } = require("../services/textUtils");
const { classifyJobInformation, normalizeSkillsList } = require("../services/jobClassifier");

router.use("/history", auth, require("./jobHistoryRoutes"));

// Trigger for sleeping / serverless hosts: external scheduler calls this with x-cron-secret.
router.post("/cleanup-expired", async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return res.status(404).json({ message: "Not found" });
  const given = String(req.header("x-cron-secret") || "");
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(secret).digest();
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ message: "Unauthorized" });
  const result = await runScheduledCleanupPass();
  if (!result.ok) return res.status(500).json({ message: "Deleted job cleanup failed" });
  return res.json(result);
});

const TRACKED_STATUSES = [
  "Interested",
  "Applied",
  "Interview Scheduled",
  "Interview",
  "Assessment",
  "Offer Received",
  "Offer",
  "Rejected",
  "Withdrawn",
];

function cleanSalary(v) {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 255) : null;
}
function cleanSkills(v, description = "") {
  if (!Array.isArray(v)) return [];
  return normalizeSkillsList(v, description).slice(0, 30);
}
function cleanOptStr(v, max = 40) {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}
function normalizeStatus(v, fallback = "Applied") {
  if (typeof v !== "string" || !v.trim()) return fallback;
  const trimmed = v.trim();
  const match = TRACKED_STATUSES.find((s) => s.toLowerCase() === trimmed.toLowerCase());
  return match || trimmed.slice(0, 50);
}

const UPDATABLE = [
  "company",
  "role",
  "status",
  "interviewDate",
  "notes",
  "applicationDate",
  "sourceUrl",
  "externalJobId",
  "description",
  "location",
  "salaryText",
  "skills",
  "experienceLevel",
  "jobType",
  "remoteType",
];

function normalizeInterviewDate(value) {
  if (!value) return null;
  if (typeof value === "string") return value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

async function recordHistory({ userId, trackedJobId, fromStatus = null, toStatus, note = null }) {
  try {
    if (!prisma.applicationHistory || typeof prisma.applicationHistory.create !== "function") return;
    await prisma.applicationHistory.create({
      data: {
        userId,
        trackedJobId,
        fromStatus,
        toStatus: toStatus || "Applied",
        note: note ? String(note).slice(0, 1000) : null,
      },
    });
  } catch (err) {
    console.warn("[jobRoutes] history write skipped:", err?.message);
  }
}

async function findExistingTrackedJob(userId, body) {
  const { externalJobId, sourceUrl, company, role } = body;
  const sourceName = resolveJobOwnership({
    userId,
    role: "user",
    sourceName: body.sourceName,
    platform: body.platform,
  }).sourceName;

  if (sourceName && externalJobId) {
    const byExternalId = await prisma.trackedJob.findFirst({
      where: { userId, sourceName, externalJobId, deletedAt: null },
    });
    if (byExternalId) return byExternalId;
  }

  if (sourceUrl) {
    const byUrl = await prisma.trackedJob.findFirst({
      where: { userId, sourceUrl, deletedAt: null },
    });
    if (byUrl) return byUrl;
  }

  if (company && role) {
    const byCompanyRole = await prisma.trackedJob.findFirst({
      where: {
        userId,
        deletedAt: null,
        company: { equals: company, mode: "insensitive" },
        role: { equals: role, mode: "insensitive" },
      },
    });
    if (byCompanyRole) return byCompanyRole;
  }

  return null;
}

// CREATE JOB (Role-aware: ADMIN -> GLOBAL job in `jobs`; USER -> PRIVATE TrackedJob + PRIVATE `jobs`)
router.post("/", auth, async (req, res) => {
  try {
    if (!req.body.company || !req.body.role) {
      return res.status(400).json({ message: "company and role are required" });
    }
    req.body.sourceUrl = normalizeJobUrl(req.body.sourceUrl);
    const role = req.user.role === "admin" ? "admin" : "user";
    const ownership = resolveJobOwnership({
      userId: req.user.id,
      role,
      sourceName: req.body.sourceName,
      platform: req.body.platform,
    });

    // ADMIN-CREATED JOB -> ALWAYS GLOBAL, visible to every user regardless of source (manual/email/extension).
    if (isAdminRole(role)) {
      const { ingestJob } = require("../services/ingestionService");
      const result = await ingestJob({
        title: String(req.body.role).trim().slice(0, 255),
        company: String(req.body.company).trim().slice(0, 255),
        description: typeof req.body.description === "string" ? req.body.description : "",
        location: cleanOptStr(req.body.location, 255),
        remoteType: cleanOptStr(req.body.remoteType, 20),
        experienceLevel: cleanOptStr(req.body.experienceLevel, 40),
        jobType: cleanOptStr(req.body.jobType, 40),
        salaryText: cleanSalary(req.body.salaryText),
        skills: cleanSkills(req.body.skills, req.body.description || ""),
        sourceName: ownership.sourceName,
        sourceType: ownership.sourceType,
        platform: ownership.platform,
        sourceUrl: req.body.sourceUrl || `internal://admin-job/${Date.now()}`,
        externalJobId: req.body.externalJobId ? String(req.body.externalJobId).slice(0, 255) : null,
        postedAt: req.body.postedAt != null ? parseSafeDate(req.body.postedAt) : new Date(),
        ownerUserId: null,
        createdByUserId: req.user.id,
        createdByRole: "ADMIN",
        visibility: "GLOBAL",
      });

      const resolvedId = result.status === "duplicate" ? result.canonicalJobId : result.jobId;
      const statusCode = result.status === "duplicate" ? 200 : 201;
      return res.status(statusCode).json({
        id: Number(resolvedId),
        engineJobId: String(resolvedId),
        company: String(req.body.company).trim(),
        role: String(req.body.role).trim(),
        title: String(req.body.role).trim(),
        location: cleanOptStr(req.body.location, 255),
        remoteType: cleanOptStr(req.body.remoteType, 20),
        experienceLevel: cleanOptStr(req.body.experienceLevel, 40),
        jobType: cleanOptStr(req.body.jobType, 40),
        salaryText: cleanSalary(req.body.salaryText),
        skills: cleanSkills(req.body.skills, req.body.description || ""),
        sourceName: ownership.sourceName,
        sourceType: ownership.sourceType,
        platform: ownership.platform,
        sourceUrl: req.body.sourceUrl || null,
        visibility: "GLOBAL",
        createdByRole: "ADMIN",
        createdByUserId: req.user.id,
        duplicate: result.status === "duplicate",
      });
    }

    // USER-CREATED JOB -> ALWAYS PRIVATE to req.user.id.
    const existing = await findExistingTrackedJob(req.user.id, req.body);
    if (existing) {
      const merged = await prisma.trackedJob.update({
        where: { id: existing.id },
        data: {
          description: existing.description || req.body.description || null,
          location: existing.location || req.body.location || null,
          sourceUrl: existing.sourceUrl || req.body.sourceUrl || null,
          externalJobId: existing.externalJobId || req.body.externalJobId || null,
          salaryText: existing.salaryText || cleanSalary(req.body.salaryText),
          skills: existing.skills && existing.skills.length ? existing.skills : cleanSkills(req.body.skills, req.body.description || ""),
          experienceLevel: existing.experienceLevel || cleanOptStr(req.body.experienceLevel, 40),
          jobType: existing.jobType || cleanOptStr(req.body.jobType, 40),
          remoteType: existing.remoteType || cleanOptStr(req.body.remoteType, 20),
        },
      });
      try {
        await bridgeTrackedJobToEngine(merged, { role: "user" });
      } catch (bridgeErr) {
        console.warn("[jobRoutes] engine bridge failed for duplicate job:", bridgeErr.message);
      }
      return res.status(200).json({ ...merged, duplicate: true });
    }

    const initialStatus = normalizeStatus(req.body.status, "Applied");
    const job = await prisma.trackedJob.create({
      data: {
        userId: req.user.id,
        company: req.body.company,
        role: req.body.role,
        status: initialStatus,
        interviewDate: normalizeInterviewDate(req.body.interviewDate),
        notes: req.body.notes,
        applicationDate: req.body.applicationDate
          ? (parseSafeDate(req.body.applicationDate) || new Date())
          : new Date(),
        sourceName: ownership.sourceName,
        platform: ownership.platform,
        sourceUrl: req.body.sourceUrl || null,
        externalJobId: req.body.externalJobId || null,
        description: req.body.description || null,
        location: req.body.location || null,
        salaryText: cleanSalary(req.body.salaryText),
        skills: cleanSkills(req.body.skills, req.body.description || ""),
        visibility: "PRIVATE",
        createdByRole: "USER",
        experienceLevel: cleanOptStr(req.body.experienceLevel, 40),
        jobType: cleanOptStr(req.body.jobType, 40),
        remoteType: cleanOptStr(req.body.remoteType, 20),
        deletedAt: null,
      },
    });

    await recordHistory({
      userId: req.user.id,
      trackedJobId: job.id,
      fromStatus: null,
      toStatus: initialStatus,
      note: `Created via ${ownership.sourceName}`,
    });

    try { await ensureCompany(job.company); } catch (e) { console.warn("[jobRoutes] ensureCompany failed:", e.message); }

    try {
      await bridgeTrackedJobToEngine(job, { role: "user" });
    } catch (bridgeErr) {
      console.warn("[jobRoutes] engine bridge failed for new job:", bridgeErr.message);
    }

    res.status(201).json({ ...job, duplicate: false });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// TRACK AN EXISTING VISIBLE JOB (User Panel: track a global or own private job without queueing Playwright)
router.post("/track/:jobId", auth, async (req, res) => {
  try {
    if (isAdminRole(req.user.role)) {
      return res.status(403).json({ message: "Application tracking is only available for user accounts." });
    }
    const jobId = Number(req.params.jobId);
    if (!Number.isInteger(jobId) || jobId < 1) {
      return res.status(400).json({ message: "Invalid job id" });
    }
    const job = await prisma.jobs.findFirst({
      where: { AND: [{ id: BigInt(jobId) }, visibleJobsWhere(req.user.id, req.user.role)] },
      include: {
        companies: { select: { name: true } },
        job_sources: { select: { name: true } },
      },
    });
    if (!job) {
      return res.status(404).json({ message: "Job not found" });
    }

    const nextStatus = normalizeStatus(req.body?.status, "Interested");
    const nextNotes = typeof req.body?.notes === "string" ? req.body.notes : undefined;
    const nextInterviewDate = "interviewDate" in (req.body || {}) ? normalizeInterviewDate(req.body.interviewDate) : undefined;
    const nextAppDate = req.body?.applicationDate ? new Date(req.body.applicationDate) : undefined;

    let trackedJob = await prisma.trackedJob.findFirst({
      where: { userId: req.user.id, engineJobId: BigInt(jobId) },
    });

    if (trackedJob) {
      const prevStatus = trackedJob.deletedAt ? null : trackedJob.status;
      trackedJob = await prisma.trackedJob.update({
        where: { id: trackedJob.id },
        data: {
          status: nextStatus,
          deletedAt: null,
          deletedBy: null,
          deletionReason: null,
          ...(nextNotes !== undefined ? { notes: nextNotes } : {}),
          ...(nextInterviewDate !== undefined ? { interviewDate: nextInterviewDate } : {}),
          ...(nextAppDate && !Number.isNaN(nextAppDate.getTime()) ? { applicationDate: nextAppDate } : {}),
          updatedAt: new Date(),
        },
      });
      if (prevStatus !== nextStatus || nextNotes) {
        await recordHistory({
          userId: req.user.id,
          trackedJobId: trackedJob.id,
          fromStatus: prevStatus,
          toStatus: nextStatus,
          note: nextNotes || null,
        });
      }
      return res.status(200).json({ data: trackedJob });
    }

    trackedJob = await prisma.trackedJob.create({
      data: {
        userId: req.user.id,
        company: job.companies?.name || "Unknown company",
        role: job.title,
        status: nextStatus,
        interviewDate: nextInterviewDate || null,
        notes: nextNotes || null,
        applicationDate: nextAppDate && !Number.isNaN(nextAppDate.getTime()) ? nextAppDate : new Date(),
        sourceName: job.job_sources?.name || "engine",
        platform: job.platform || null,
        sourceUrl: job.source_url,
        externalJobId: job.external_job_id,
        description: job.description,
        location: job.location,
        salaryText: job.salary_text || null,
        skills: job.skills || [],
        experienceLevel: job.experience_level || null,
        jobType: job.job_type || null,
        remoteType: job.remote_type || null,
        engineJobId: BigInt(jobId),
        visibility: "PRIVATE",
        createdByRole: "USER",
        deletedAt: null,
      },
    });

    await recordHistory({
      userId: req.user.id,
      trackedJobId: trackedJob.id,
      fromStatus: null,
      toStatus: nextStatus,
      note: "Tracked from job feed",
    });

    await logSystemActivity({
      actorUserId: req.user.id,
      actorRole: "USER",
      action: "application_tracked",
      targetType: "tracked_job",
      targetId: String(trackedJob.id),
      summary: `User tracked "${trackedJob.role}" at ${trackedJob.company} as ${nextStatus}`,
    });

    res.status(201).json({ data: trackedJob });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET ALL JOBS (User's own active tracked applications)
router.get("/", auth, async (req, res) => {
  try {
    const jobs = await prisma.trackedJob.findMany({
      where: { userId: req.user.id, deletedAt: null },
      orderBy: { applicationDate: "desc" },
    });

    res.json(jobs);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET UNIFIED APPLIED JOBS
router.get("/applied", auth, async (req, res) => {
  try {
    const jobs = await getAppliedJobsForUser(req.user.id);
    res.json({ data: jobs });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET APPLICATION HISTORY FOR A TRACKED JOB
router.get("/:id/history", auth, async (req, res) => {
  try {
    const trackedId = Number(req.params.id);
    if (!Number.isInteger(trackedId) || trackedId < 1) {
      return res.status(400).json({ message: "Invalid job id" });
    }
    const existing = await prisma.trackedJob.findFirst({
      where: { id: trackedId, userId: req.user.id, deletedAt: null },
      select: { id: true },
    });
    if (!existing) {
      return res.status(404).json({ message: "Job not found" });
    }
    const history = prisma.applicationHistory
      ? await prisma.applicationHistory.findMany({
          where: { trackedJobId: trackedId, userId: req.user.id },
          orderBy: { changedAt: "desc" },
        })
      : [];
    res.json({ data: history });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// UPDATE JOB
router.put("/:id", auth, async (req, res) => {
  try {
    const trackedId = parseInt(req.params.id, 10);
    if (!Number.isInteger(trackedId) || trackedId < 1) {
      return res.status(400).json({ message: "Invalid job id" });
    }

    const existing = await prisma.trackedJob.findFirst({
      where: { id: trackedId, userId: req.user.id, deletedAt: null },
    });
    if (!existing) {
      return res.status(404).json({ message: "Job not found" });
    }

    const data = {};
    for (const key of UPDATABLE) if (key in (req.body || {})) data[key] = req.body[key];
    if ("sourceUrl" in data) data.sourceUrl = normalizeJobUrl(data.sourceUrl);
    if ("salaryText" in data) data.salaryText = cleanSalary(data.salaryText);
    if ("skills" in data) data.skills = cleanSkills(data.skills);
    if ("experienceLevel" in data) data.experienceLevel = cleanOptStr(data.experienceLevel, 40);
    if ("jobType" in data) data.jobType = cleanOptStr(data.jobType, 40);
    if ("remoteType" in data) data.remoteType = cleanOptStr(data.remoteType, 20);
    if ("status" in data) data.status = normalizeStatus(data.status, existing.status || "Applied");
    if (typeof data.company === "string" && !data.company.trim()) delete data.company;
    if (typeof data.role === "string" && !data.role.trim()) delete data.role;
    if ("interviewDate" in data) {
      data.interviewDate = normalizeInterviewDate(data.interviewDate);
    }
    if ("applicationDate" in data && data.applicationDate) {
      data.applicationDate = new Date(data.applicationDate);
    }
    data.updatedAt = new Date();

    const job = await prisma.trackedJob.updateMany({
      where: {
        id: trackedId,
        userId: req.user.id,
        deletedAt: null,
      },
      data,
    });

    if (job.count === 0) {
      return res.status(404).json({ message: "Job not found" });
    }

    if ("status" in data && data.status !== existing.status) {
      await recordHistory({
        userId: req.user.id,
        trackedJobId: trackedId,
        fromStatus: existing.status,
        toStatus: data.status,
        note: typeof req.body?.historyNote === "string" ? req.body.historyNote : null,
      });
    }

    try {
      const updated = await prisma.trackedJob.findFirst({
        where: { id: trackedId, userId: req.user.id },
      });
      if (updated) await bridgeTrackedJobToEngine(updated, { role: "user" });
    } catch (bridgeErr) {
      console.warn("[jobRoutes] engine bridge failed for updated job:", bridgeErr.message);
    }

    res.json({ message: "Job updated" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE JOB (RBAC + ownership enforced server-side; soft deletes tracked job & owned private engine job)
router.delete("/:id", auth, async (req, res) => {
  try {
    const rawId = String(req.params.id || "").trim();
    if (!/^\d+$/.test(rawId)) {
      return res.status(400).json({ message: "Invalid job id" });
    }
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ message: "Invalid job id" });
    }

    const existing = await prisma.trackedJob.findUnique({
      where: { id },
      select: { id: true, userId: true, engineJobId: true, role: true, company: true, deletedAt: true },
    });

    if (existing && !existing.deletedAt) {
      const admin = isAdminRole(req.user.role);
      if (!admin && Number(existing.userId) !== Number(req.user.id)) {
        return res.status(403).json({
          message: "You do not have permission to delete this job",
          code: "forbidden_job_delete",
        });
      }

      const now = new Date();
      const reason = typeof req.body?.reason === "string" && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 255)
        : null;

      const softDeletedOk = await runInTx(prisma, async (tx) => {
        const updated = await tx.trackedJob.updateMany({
          where: { id, deletedAt: null },
          data: { deletedAt: now, deletedBy: req.user.id, deletionReason: reason },
        });

        if (!updated || updated.count === 0) {
          return false;
        }

        // If this tracked job owned a private engine job, soft-delete that private engine row too
        // (never touches GLOBAL admin-created jobs).
        if (existing.engineJobId && tx.jobs && typeof tx.jobs.updateMany === "function") {
          await tx.jobs.updateMany({
            where: {
              id: existing.engineJobId,
              owner_user_id: existing.userId,
              visibility: "PRIVATE",
              deleted_at: null,
            },
            data: { deleted_at: now, deleted_by: req.user.id, deletion_reason: reason },
          });
        }

        await writeDeletionAudit(tx, {
          jobId: existing.engineJobId || null,
          trackedJobId: existing.id,
          deletedByUserId: req.user.id,
          deletedByRole: admin ? "ADMIN" : "USER",
          deletionType: "SOFT_DELETE",
          jobVisibility: "PRIVATE",
          jobOwnerUserId: existing.userId,
          jobTitle: existing.role ? String(existing.role).slice(0, 255) : null,
          companyName: existing.company ? String(existing.company).slice(0, 255) : null,
          reason,
          deletedAt: now,
        });

        return true;
      });

      if (!softDeletedOk) {
        return res.status(404).json({ message: "Job not found or already deleted" });
      }

      return res.json({ message: "Job deleted", data: { id, softDeleted: true } });
    }

    // Fallback: allow deleting catalog/engine `jobs` rows via /api/jobs/:id with strict RBAC + ownership checks.
    const data = await softDeleteJob({
      jobId: id,
      actor: { id: req.user.id, role: req.user.role },
      reason: req.body?.reason,
    });
    return res.json({ message: "Job deleted", data });
  } catch (err) {
    if (err instanceof JobActionError) {
      return res.status(err.status).json({ message: err.message, code: err.code });
    }
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
