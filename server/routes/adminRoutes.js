// Admin Panel API. Mounted with BOTH authMiddleware and requireAdmin (see server.js),
// so every route here is admin-only on the server regardless of what the UI shows.
const router = require("express").Router();
const prisma = require("../lib/prisma");
const { ADMIN_ROLE } = require("../middleware/requireAdmin");
const { deleteJob, deleteCompany, deleteSource, sendDeletionError } = require("../services/catalogDeletion");
const { STATUS } = require("../lib/accountStatus");
const { deleteUserAccount, LastAdminError } = require("../services/accountDeletion");
const { logSystemActivity } = require("../services/systemActivityService");
const { resolveJobOwnership } = require("../services/visibility");
const { getDeletionAuditLogs } = require("../services/jobHistoryService");
const { parseSafeDate } = require("../services/textUtils");

const USER_ROLE = "user";
const parseId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const safeCall = async (fn, fallback) => {
  try { return await fn(); } catch { return fallback; }
};

// Bounds concurrent Prisma calls per request so /admin/overview never spikes
// Neon's pooled connection limit when workers are active simultaneously.
async function runInBatches(thunks, batchSize = 4) {
  const results = [];
  for (let i = 0; i < thunks.length; i += batchSize) {
    const chunk = thunks.slice(i, i + batchSize);
    results.push(...(await Promise.all(chunk.map((fn) => fn()))));
  }
  return results;
}

function buildDateBuckets(days = 14) {
  const buckets = [];
  const map = new Map();
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(today.getTime() - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    const entry = { date: key, label: d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }), count: 0 };
    buckets.push(entry);
    map.set(key, entry);
  }
  return { buckets, map };
}

// GET /api/admin/overview -> centralized system management telemetry (never individual user resume/application private stats)
router.get("/overview", async (req, res) => {
  try {
    const dbStart = Date.now();
    const dbHealth = typeof prisma.checkDatabaseHealth === "function"
      ? await prisma.checkDatabaseHealth(prisma)
      : await safeCall(async () => {
          if (typeof prisma.$queryRaw === "function") {
            await prisma.$queryRaw`SELECT 1`;
            return { ok: true, latencyMs: Date.now() - dbStart };
          }
          await prisma.user.count();
          return { ok: true, latencyMs: Date.now() - dbStart };
        }, { ok: false, latencyMs: null });

    const [
      users,
      admins,
      activeUsers,
      blockedUsers,
      totalJobs,
      adminCreatedJobs,
      userCreatedJobs,
      companies,
      sources,
      runs,
      emailEngineJobs,
      extensionEngineJobs,
      manualEngineJobs,
      discoveryEngineJobs,
      unbridgedEmail,
      unbridgedExtension,
      unbridgedManual,
      recentUsersRaw,
      recentJobsRaw,
      recentActivitiesRaw,
      trendUsersRaw,
      queuedRuns,
      runningRuns,
      failedRuns24h,
    ] = await runInBatches([
      () => prisma.user.count({ where: { role: USER_ROLE } }),
      () => prisma.user.count({ where: { role: ADMIN_ROLE } }),
      () => safeCall(() => prisma.user.count({ where: { role: USER_ROLE, status: STATUS.ACTIVE } }), 0),
      () => prisma.user.count({ where: { role: USER_ROLE, status: STATUS.BLOCKED } }),
      () => safeCall(() => prisma.jobs.count({ where: { status: { not: "duplicate" }, deleted_at: null } }), 0),
      () => safeCall(() => prisma.jobs.count({ where: { status: { not: "duplicate" }, deleted_at: null, created_by_role: "ADMIN" } }), 0),
      () => safeCall(() => prisma.jobs.count({ where: { status: { not: "duplicate" }, deleted_at: null, created_by_role: "USER" } }), 0),
      () => prisma.companies.count(),
      () => prisma.job_sources.count({ where: { scope: "global" } }),
      () => prisma.scrapeRun.count(),
      () => safeCall(() => prisma.jobs.count({ where: { status: { not: "duplicate" }, deleted_at: null, source_type: "EMAIL" } }), 0),
      () => safeCall(() => prisma.jobs.count({ where: { status: { not: "duplicate" }, deleted_at: null, source_type: "BROWSER_EXTENSION" } }), 0),
      () => safeCall(() => prisma.jobs.count({ where: { status: { not: "duplicate" }, deleted_at: null, source_type: "MANUAL" } }), 0),
      () => safeCall(() => prisma.jobs.count({ where: { status: { not: "duplicate" }, deleted_at: null, source_type: "DISCOVERY" } }), 0),
      () => safeCall(() => prisma.trackedJob.count({ where: { engineJobId: null, deletedAt: null, sourceName: "gmail" } }), 0),
      () => safeCall(() => prisma.trackedJob.count({ where: { engineJobId: null, deletedAt: null, sourceName: "extension" } }), 0),
      () => safeCall(() => prisma.trackedJob.count({ where: { engineJobId: null, deletedAt: null, OR: [{ sourceName: "manual" }, { sourceName: null }] } }), 0),
      () => safeCall(() => prisma.user.findMany({
        where: { role: USER_ROLE },
        select: { id: true, name: true, email: true, role: true, status: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 6,
      }), []),
      () => safeCall(() => prisma.jobs.findMany({
        where: { status: { not: "duplicate" }, deleted_at: null },
        select: {
          id: true,
          title: true,
          location: true,
          visibility: true,
          created_by_role: true,
          source_type: true,
          platform: true,
          scraped_at: true,
          companies: { select: { name: true } },
          job_sources: { select: { name: true } },
          createdBy: { select: { id: true, name: true, role: true } },
        },
        orderBy: { scraped_at: "desc" },
        take: 8,
      }), []),
      () => safeCall(() => prisma.systemActivity.findMany({
        orderBy: { createdAt: "desc" },
        take: 12,
      }), []),
      () => safeCall(() => prisma.user.findMany({
        where: { role: USER_ROLE, createdAt: { gte: new Date(Date.now() - 14 * 86400000) } },
        select: { createdAt: true },
      }), []),
      () => safeCall(() => prisma.scrapeRun.count({ where: { status: "queued" } }), 0),
      () => safeCall(() => prisma.scrapeRun.count({ where: { status: "running" } }), 0),
      () => safeCall(() => prisma.scrapeRun.count({ where: { status: "failed", createdAt: { gte: new Date(Date.now() - 86400000) } } }), 0),
    ], 4);

    const emailJobs = emailEngineJobs + unbridgedEmail;
    const extensionJobs = extensionEngineJobs + unbridgedExtension;
    const manualJobs = manualEngineJobs + unbridgedManual;
    const discoveryJobs = discoveryEngineJobs;

    const { buckets: userRegistrationTrends, map: trendMap } = buildDateBuckets(14);
    for (const u of trendUsersRaw) {
      if (!u.createdAt) continue;
      const key = new Date(u.createdAt).toISOString().slice(0, 10);
      const bucket = trendMap.get(key);
      if (bucket) bucket.count += 1;
    }

    const recentJobs = recentJobsRaw.map((j) => ({
      id: Number(j.id),
      title: j.title,
      company: j.companies?.name || "Unknown company",
      location: j.location || null,
      visibility: j.visibility || "GLOBAL",
      createdByRole: j.created_by_role || "ADMIN",
      sourceType: j.source_type || "DISCOVERY",
      sourceName: j.job_sources?.name || null,
      platform: j.platform || null,
      creatorName: j.createdBy?.name || (j.created_by_role === "ADMIN" ? "System / Admin" : "User"),
      createdAt: j.scraped_at,
    }));

    // If system_activities has no records yet (e.g. fresh migration), synthesize honest feed
    // from actual recent registrations and jobs rather than returning an empty box.
    const recentActivities = recentActivitiesRaw.length
      ? recentActivitiesRaw
      : [
          ...recentUsersRaw.map((u) => ({
            id: `user-${u.id}`,
            actorRole: "USER",
            action: "user_registered",
            targetType: "user",
            targetId: String(u.id),
            summary: `New user registered: ${u.name || u.email}`,
            createdAt: u.createdAt,
          })),
          ...recentJobs.map((j) => ({
            id: `job-${j.id}`,
            actorRole: j.createdByRole,
            action: "job_created",
            targetType: "job",
            targetId: String(j.id),
            summary: `${j.createdByRole === "ADMIN" ? "Admin" : "User"} added ${j.visibility.toLowerCase()} job "${j.title}" at ${j.company}`,
            createdAt: j.createdAt,
          })),
        ]
          .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
          .slice(0, 10);

    const jobSourceDistribution = [
      { source: "MANUAL", label: "Manual", count: manualJobs },
      { source: "EMAIL", label: "Email Ingestion", count: emailJobs },
      { source: "BROWSER_EXTENSION", label: "Browser Extension", count: extensionJobs },
      { source: "DISCOVERY", label: "Job Discovery", count: discoveryJobs },
    ];

    let redisReady = false;
    const redisConfigured = Boolean(process.env.REDIS_URL || process.env.REDIS_HOST);
    try {
      const qMod = require.cache[require.resolve("../queue")];
      if (qMod && qMod.exports && qMod.exports.connection) {
        redisReady = qMod.exports.connection.status === "ready";
      }
    } catch { /* queue not loaded */ }

    res.json({
      data: {
        users,
        totalUsers: users,
        admins,
        totalAdmins: admins,
        activeUsers,
        blockedUsers,
        jobs: totalJobs,
        totalJobs,
        adminCreatedJobs,
        globalJobs: adminCreatedJobs,
        userCreatedJobs,
        privateJobs: userCreatedJobs,
        emailJobs,
        extensionJobs,
        manualJobs,
        discoveryJobs,
        companies,
        sources,
        discoveryRuns: runs,
        recentUsers: recentUsersRaw,
        recentJobs,
        recentActivities,
        jobSourceDistribution,
        userRegistrationTrends,
        systemHealth: {
          database: dbHealth,
          redis: {
            configured: redisConfigured,
            status: redisReady ? "connected" : "standby",
          },
          discoveryQueue: {
            queued: queuedRuns,
            running: runningRuns,
            failed24h: failedRuns24h,
          },
          uptimeSeconds: Math.round(process.uptime()),
        },
      },
    });
  } catch (err) {
    res.status(500).json({ message: "Could not load overview" });
  }
});

// ---------------------------------------------------------------------------------------------
// Admin Profile (strictly separated from candidate career / resume data)
// ---------------------------------------------------------------------------------------------
const FORBIDDEN_RESUME_KEYS = [
  "resumeText",
  "resume_text",
  "resumeContent",
  "parsed",
  "skills",
  "experienceYears",
  "experience_years",
  "skillWeights",
  "skill_weights",
];

router.get("/profile", async (req, res) => {
  try {
    const admin = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { id: true, name: true, email: true, role: true, status: true, createdAt: true, tokenVersion: true },
    });
    if (!admin) return res.status(404).json({ message: "Account not found" });

    let activeSessions = 0;
    let lastActiveAt = null;
    if (prisma.userSession && typeof prisma.userSession.findMany === "function") {
      const sessions = await safeCall(() => prisma.userSession.findMany({
        where: { userId: req.user.id, revokedAt: null },
        select: { lastUsedAt: true },
        orderBy: { lastUsedAt: "desc" },
      }), []);
      activeSessions = sessions.length;
      lastActiveAt = sessions[0]?.lastUsedAt || null;
    }

    res.json({
      data: {
        id: admin.id,
        name: admin.name,
        email: admin.email,
        role: admin.role === ADMIN_ROLE ? ADMIN_ROLE : "user",
        status: admin.status === STATUS.BLOCKED ? STATUS.BLOCKED : STATUS.ACTIVE,
        createdAt: admin.createdAt,
        security: {
          activeSessions,
          lastActiveAt,
          tokenVersion: admin.tokenVersion ?? 0,
          passwordProtection: true,
        },
      },
    });
  } catch (err) {
    res.status(500).json({ message: "Could not load admin profile" });
  }
});

router.patch("/profile", async (req, res) => {
  try {
    const body = req.body || {};
    for (const bad of FORBIDDEN_RESUME_KEYS) {
      if (bad in body) {
        return res.status(400).json({
          message: "Admin profiles cannot store resume, skills, or candidate career fields.",
          code: "admin_no_candidate_profile",
        });
      }
    }

    const data = {};
    if (typeof body.name === "string") {
      const cleanName = body.name.trim();
      if (cleanName.length < 2 || cleanName.length > 255) {
        return res.status(400).json({ message: "Name must be between 2 and 255 characters" });
      }
      data.name = cleanName;
    }
    if (typeof body.email === "string") {
      const cleanEmail = body.email.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 255) {
        return res.status(400).json({ message: "Enter a valid email address" });
      }
      const existing = await prisma.user.findUnique({ where: { email: cleanEmail }, select: { id: true } });
      if (existing && existing.id !== req.user.id) {
        return res.status(409).json({ message: "That email address is already in use" });
      }
      data.email = cleanEmail;
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ message: "Provide name or email to update" });
    }

    const updated = await prisma.user.update({
      where: { id: req.user.id },
      data,
      select: { id: true, name: true, email: true, role: true, status: true, createdAt: true },
    });

    await logSystemActivity({
      actorUserId: req.user.id,
      actorRole: "ADMIN",
      action: "admin_profile_updated",
      targetType: "user",
      targetId: String(req.user.id),
      summary: `Admin ${updated.email} updated account profile`,
    });

    res.json({ data: updated });
  } catch (err) {
    res.status(500).json({ message: "Could not update admin profile" });
  }
});

// ---------------------------------------------------------------------------------------------
// Admin Job Catalog Management (create GLOBAL jobs & inspect all system jobs)
// ---------------------------------------------------------------------------------------------
const MAX_PAGE_SIZE = 200;
const parseInt10 = (v, d) => { const n = Number.parseInt(String(v), 10); return Number.isFinite(n) && n > 0 ? n : d; };

router.get("/jobs", async (req, res) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    const visibility = typeof req.query.visibility === "string" ? req.query.visibility.toUpperCase() : "";
    const createdByRole = typeof req.query.createdByRole === "string" ? req.query.createdByRole.toUpperCase() : "";
    const sourceType = typeof req.query.sourceType === "string" ? req.query.sourceType.toUpperCase() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const pageSize = Math.min(parseInt10(req.query.pageSize, 24), MAX_PAGE_SIZE);
    const page = parseInt10(req.query.page, 1);

    const where = {
      status: status || { not: "duplicate" },
      deleted_at: null,
    };
    if (visibility === "GLOBAL" || visibility === "PRIVATE") where.visibility = visibility;
    if (createdByRole === "ADMIN" || createdByRole === "USER") where.created_by_role = createdByRole;
    if (["MANUAL", "EMAIL", "BROWSER_EXTENSION", "DISCOVERY"].includes(sourceType)) where.source_type = sourceType;
    if (q) {
      where.OR = [
        { title: { contains: q, mode: "insensitive" } },
        { location: { contains: q, mode: "insensitive" } },
        { companies: { name: { contains: q, mode: "insensitive" } } },
      ];
    }

    const [total, rows] = await Promise.all([
      prisma.jobs.count({ where }),
      prisma.jobs.findMany({
        where,
        include: {
          companies: { select: { name: true } },
          job_sources: { select: { name: true, scope: true } },
          createdBy: { select: { id: true, name: true, email: true, role: true } },
        },
        orderBy: { scraped_at: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    res.json({ data: rows, meta: { total, page, pageSize } });
  } catch (err) {
    res.status(500).json({ message: "Could not load jobs" });
  }
});

router.post("/jobs", async (req, res) => {
  try {
    const b = req.body || {};
    const title = typeof b.title === "string" ? b.title.trim() : typeof b.role === "string" ? b.role.trim() : "";
    const company = typeof b.company === "string" ? b.company.trim() : "";
    if (!title || !company) {
      return res.status(400).json({ message: "title and company are required" });
    }

    const ownership = resolveJobOwnership({
      userId: req.user.id,
      role: "admin",
      sourceName: b.sourceName || "manual",
      platform: b.platform,
    });

    const { ingestJob } = require("../services/ingestionService");
    const result = await ingestJob({
      title: title.slice(0, 255),
      company: company.slice(0, 255),
      description: typeof b.description === "string" ? b.description : "",
      location: typeof b.location === "string" && b.location.trim() ? b.location.trim().slice(0, 255) : null,
      remoteType: typeof b.remoteType === "string" && b.remoteType.trim() ? b.remoteType.trim().slice(0, 20) : null,
      experienceLevel: typeof b.experienceLevel === "string" && b.experienceLevel.trim() ? b.experienceLevel.trim().slice(0, 40) : null,
      jobType: typeof b.jobType === "string" && b.jobType.trim() ? b.jobType.trim().slice(0, 40) : null,
      salaryText: typeof b.salaryText === "string" && b.salaryText.trim() ? b.salaryText.trim().slice(0, 255) : null,
      skills: Array.isArray(b.skills)
        ? b.skills.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim().slice(0, 60)).slice(0, 30)
        : typeof b.skills === "string"
        ? b.skills.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 30)
        : [],
      sourceName: ownership.sourceName,
      sourceType: ownership.sourceType,
      platform: ownership.platform,
      sourceUrl: typeof b.sourceUrl === "string" && b.sourceUrl.trim() ? b.sourceUrl.trim() : `internal://admin-job/${Date.now()}`,
      externalJobId: b.externalJobId ? String(b.externalJobId).slice(0, 255) : null,
      postedAt: b.postedAt != null ? parseSafeDate(b.postedAt) : new Date(),
      ownerUserId: null,
      createdByUserId: req.user.id,
      createdByRole: "ADMIN",
      visibility: "GLOBAL",
    });

    const resolvedId = result.status === "duplicate" ? result.canonicalJobId : result.jobId;
    const created = await safeCall(
      () => prisma.jobs.findUnique({
        where: { id: BigInt(resolvedId) },
        include: { companies: { select: { name: true } }, job_sources: { select: { name: true } } },
      }),
      null,
    );

    res.status(result.status === "duplicate" ? 200 : 201).json({
      data: created
        ? {
            ...created,
            visibility: created.visibility || "GLOBAL",
            createdByRole: created.created_by_role || "ADMIN",
            sourceType: created.source_type || ownership.sourceType,
          }
        : {
            id: resolvedId,
            title,
            visibility: "GLOBAL",
            created_by_role: "ADMIN",
            createdByRole: "ADMIN",
            source_type: ownership.sourceType,
            sourceType: ownership.sourceType,
          },
      duplicate: result.status === "duplicate",
    });
  } catch (err) {
    res.status(500).json({ message: err.message || "Could not create global job" });
  }
});

// ---------------------------------------------------------------------------------------------
// User management
// ---------------------------------------------------------------------------------------------
router.get("/users", async (req, res) => {
  try {
    const where = {};
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
    if (q) where.OR = [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }];
    if (req.query.status !== undefined && req.query.status !== "") {
      const status = String(req.query.status).toUpperCase();
      if (status !== STATUS.ACTIVE && status !== STATUS.BLOCKED) return res.status(400).json({ message: 'status must be "ACTIVE" or "BLOCKED"' });
      where.status = status;
    }
    if (req.query.role !== undefined && req.query.role !== "") {
      if (req.query.role !== "admin" && req.query.role !== "user") return res.status(400).json({ message: 'role must be "admin" or "user"' });
      where.role = req.query.role;
    }
    const pageSize = Math.min(parseInt10(req.query.pageSize, 50), MAX_PAGE_SIZE);
    const page = parseInt10(req.query.page, 1);

    const [total, totalUsers, totalAdmins, activeUsers, blockedUsers, rows] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.count({ where: { role: USER_ROLE } }),
      prisma.user.count({ where: { role: ADMIN_ROLE } }),
      safeCall(() => prisma.user.count({ where: { role: USER_ROLE, status: STATUS.ACTIVE } }), 0),
      safeCall(() => prisma.user.count({ where: { role: USER_ROLE, status: STATUS.BLOCKED } }), 0),
      prisma.user.findMany({
        where,
        select: { id: true, name: true, email: true, role: true, status: true, createdAt: true, blockedAt: true, gmailRefreshToken: true, _count: { select: { trackedJobs: true } } },
        orderBy: { id: "asc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);

    const lastActive = new Map();
    if (rows.length && prisma.userSession && prisma.userSession.groupBy) {
      const groups = await prisma.userSession.groupBy({ by: ["userId"], where: { userId: { in: rows.map((u) => u.id) } }, _max: { lastUsedAt: true } });
      for (const g of groups) lastActive.set(g.userId, g._max && g._max.lastUsedAt ? g._max.lastUsedAt : null);
    }

    const data = rows.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role === ADMIN_ROLE ? ADMIN_ROLE : "user",
      status: u.status === STATUS.BLOCKED ? STATUS.BLOCKED : STATUS.ACTIVE,
      createdAt: u.createdAt,
      blockedAt: u.blockedAt || null,
      gmailConnected: Boolean(u.gmailRefreshToken),
      trackedJobs: u._count ? u._count.trackedJobs : 0,
      lastActiveAt: lastActive.get(u.id) || null,
    }));
    res.json({ data, meta: { total, totalUsers, totalAdmins, activeUsers, blockedUsers, page, pageSize } });
  } catch (err) {
    res.status(500).json({ message: "Could not load users" });
  }
});

async function loadManageableTarget(req, res) {
  const id = parseId(req.params.id);
  if (!id) { res.status(400).json({ message: "Invalid user id" }); return null; }
  if (id === req.user.id) { res.status(400).json({ message: "You cannot block or delete your own account.", code: "cannot_modify_self" }); return null; }
  const target = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, status: true } });
  if (!target) { res.status(404).json({ message: "User not found" }); return null; }
  if (target.role === ADMIN_ROLE) {
    res.status(403).json({ message: "Administrator accounts cannot be blocked or deleted here. Change the role to user first.", code: "cannot_manage_admin" });
    return null;
  }
  return target;
}

const auditLog = (req, action, targetId) => console.log(`[admin-audit] admin#${req.user.id} ${action} user#${targetId}`);

router.post("/users/:id/block", async (req, res) => {
  try {
    const target = await loadManageableTarget(req, res);
    if (!target) return;
    if (target.status !== STATUS.BLOCKED) {
      await prisma.$transaction(async (tx) => {
        await tx.user.update({ where: { id: target.id }, data: { status: STATUS.BLOCKED, blockedAt: new Date(), tokenVersion: { increment: 1 } } });
        await tx.userSession.updateMany({ where: { userId: target.id, revokedAt: null }, data: { revokedAt: new Date() } });
      });
      auditLog(req, "blocked", target.id);
      await logSystemActivity({ actorUserId: req.user.id, actorRole: "ADMIN", action: "user_blocked", targetType: "user", targetId: String(target.id), summary: `Admin blocked user #${target.id}` });
    }
    res.json({ message: "User blocked", data: { id: target.id, status: STATUS.BLOCKED } });
  } catch (err) {
    res.status(500).json({ message: "Could not block user" });
  }
});

router.post("/users/:id/unblock", async (req, res) => {
  try {
    const target = await loadManageableTarget(req, res);
    if (!target) return;
    if (target.status !== STATUS.ACTIVE) {
      await prisma.user.update({ where: { id: target.id }, data: { status: STATUS.ACTIVE, blockedAt: null } });
      auditLog(req, "unblocked", target.id);
      await logSystemActivity({ actorUserId: req.user.id, actorRole: "ADMIN", action: "user_unblocked", targetType: "user", targetId: String(target.id), summary: `Admin unblocked user #${target.id}` });
    }
    res.json({ message: "User unblocked", data: { id: target.id, status: STATUS.ACTIVE } });
  } catch (err) {
    res.status(500).json({ message: "Could not unblock user" });
  }
});

router.delete("/users/:id", async (req, res) => {
  try {
    const target = await loadManageableTarget(req, res);
    if (!target) return;
    const result = await deleteUserAccount(target.id);
    if (!result.deleted) return res.status(404).json({ message: "User not found" });
    auditLog(req, "deleted", target.id);
    await logSystemActivity({ actorUserId: req.user.id, actorRole: "ADMIN", action: "user_deleted", targetType: "user", targetId: String(target.id), summary: `Admin deleted user #${target.id}` });
    res.json({ message: "User deleted", data: { id: target.id } });
  } catch (err) {
    if (err instanceof LastAdminError) return res.status(409).json({ message: err.message, code: err.code });
    res.status(500).json({ message: "Could not delete user" });
  }
});

router.patch("/users/:id/role", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const role = req.body && req.body.role;
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: "Invalid user id" });
    if (role !== "admin" && role !== "user") return res.status(400).json({ message: 'role must be "admin" or "user"' });
    if (id === req.user.id) return res.status(400).json({ message: "You cannot change your own role." });
    const target = await prisma.user.findUnique({ where: { id }, select: { id: true } });
    if (!target) return res.status(404).json({ message: "User not found" });
    const updated = await prisma.user.update({ where: { id }, data: { role }, select: { id: true, name: true, email: true, role: true } });
    await logSystemActivity({ actorUserId: req.user.id, actorRole: "ADMIN", action: "user_role_changed", targetType: "user", targetId: String(id), summary: `Admin set ${updated.email} role to ${role}` });
    res.json({ data: updated });
  } catch (err) {
    res.status(500).json({ message: "Could not update role" });
  }
});

const truthy = (v) => v === "true" || v === "1" || v === true;

router.delete("/jobs/:id", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: "Invalid job id" });
  try { res.json({ message: "Job deleted", ...(await deleteJob(id)) }); } catch (err) { sendDeletionError(res, err); }
});

router.delete("/companies/:id", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: "Invalid company id" });
  try { res.json({ message: "Company deleted", ...(await deleteCompany(id, { withJobs: truthy(req.query.withJobs) })) }); } catch (err) { sendDeletionError(res, err); }
});

router.delete("/sources/:id", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: "Invalid source id" });
  try { res.json({ message: "Source deleted", ...(await deleteSource(id, { withJobs: truthy(req.query.withJobs) })) }); } catch (err) { sendDeletionError(res, err); }
});

router.get("/audit-logs/deletions", async (req, res) => {
  try {
    const result = await getDeletionAuditLogs({
      page: req.query.page,
      pageSize: req.query.pageSize,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ message: "Could not load deletion audit logs" });
  }
});

module.exports = router;
