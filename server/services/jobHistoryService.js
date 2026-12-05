const prisma = require("../lib/prisma");
const { isAdminRole, VISIBILITY, CREATOR_ROLE } = require("./visibility");
const { logSystemActivity } = require("./systemActivityService");

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const IN_FLIGHT_APP_STATUSES = ["queued", "pending", "applying", "processing", "running"];

class JobActionError extends Error {
  constructor(status, message, code = "job_action_error", extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

async function runInTx(db, fn) {
  if (db && typeof db.$transaction === "function") {
    return db.$transaction(fn);
  }
  return fn(db);
}

function getCreationTimestamp(job) {
  const raw = job?.created_at || job?.scraped_at || job?.createdAt || job?.posted_at;
  const d = raw ? new Date(raw) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

function parsePositiveInt(value) {
  if (value === undefined || value === null || value === "") return null;
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) return null;
  const n = Number(str);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Server-side authorization matrix:
 *  - Admin: can delete any GLOBAL job and perform authorized moderation on any job.
 *  - User:  can delete ONLY jobs created/owned by themselves (never Admin-created GLOBAL
 *           jobs, never another user's jobs).
 */
function canDeleteJob(actor, job) {
  if (!actor || !actor.id || !job) return false;
  if (isAdminRole(actor.role)) return true;

  const actorId = Number(actor.id);
  if (!Number.isInteger(actorId) || actorId < 1) return false;

  const vis = String(job.visibility || (job.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL)).toUpperCase();
  const creatorRole = String(job.created_by_role || (job.owner_user_id ? CREATOR_ROLE.USER : CREATOR_ROLE.ADMIN)).toUpperCase();

  // Regular users can NEVER delete Admin-created global jobs.
  if (vis === VISIBILITY.GLOBAL && creatorRole !== CREATOR_ROLE.USER) {
    return false;
  }

  const ownsByOwnerCol = job.owner_user_id != null && Number(job.owner_user_id) === actorId;
  const ownsByCreatorCol =
    job.created_by_user_id != null &&
    Number(job.created_by_user_id) === actorId &&
    creatorRole === CREATOR_ROLE.USER;

  return ownsByOwnerCol || ownsByCreatorCol;
}

function canViewJob(actor, job) {
  if (!actor || !actor.id || !job) return false;
  if (isAdminRole(actor.role)) return true;
  if (job.deleted_at != null) return false;
  const vis = String(job.visibility || (job.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL)).toUpperCase();
  if (vis === VISIBILITY.GLOBAL && job.owner_user_id == null) return true;
  return job.owner_user_id != null && Number(job.owner_user_id) === Number(actor.id);
}

function buildSqlFilters({
  userId,
  isAdmin,
  showDeleted,
  search,
  visibility,
  ownerId,
  sourceType,
  year,
  month,
}) {
  const clauses = ["j.status IS DISTINCT FROM 'duplicate'"];
  const params = [];
  const push = (val) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (showDeleted) {
    clauses.push("j.deleted_at IS NOT NULL");
  } else {
    clauses.push("j.deleted_at IS NULL");
  }

  if (!isAdmin) {
    const uidPlaceholder = push(Number(userId));
    clauses.push(
      `((j.visibility = 'GLOBAL' AND j.owner_user_id IS NULL) OR j.owner_user_id = ${uidPlaceholder}::int)`,
    );
  } else if (ownerId) {
    const ownerPlaceholder = push(Number(ownerId));
    clauses.push(`(j.owner_user_id = ${ownerPlaceholder}::int OR j.created_by_user_id = ${ownerPlaceholder}::int)`);
  }

  if (visibility === VISIBILITY.GLOBAL || visibility === VISIBILITY.PRIVATE) {
    const visPlaceholder = push(visibility);
    clauses.push(`j.visibility = ${visPlaceholder}`);
  }

  if (["MANUAL", "EMAIL", "BROWSER_EXTENSION", "DISCOVERY"].includes(sourceType)) {
    const srcPlaceholder = push(sourceType);
    clauses.push(`j.source_type = ${srcPlaceholder}`);
  }

  if (search) {
    const qPlaceholder = push(`%${search}%`);
    clauses.push(
      `(j.title ILIKE ${qPlaceholder} OR COALESCE(c.name, '') ILIKE ${qPlaceholder} OR COALESCE(j.location, '') ILIKE ${qPlaceholder})`,
    );
  }

  const tsExpr = "COALESCE(j.created_at, j.scraped_at, now()) AT TIME ZONE 'UTC'";
  const whereWithoutDate = clauses.join(" AND ");
  const dateClauses = [...clauses];

  if (year) {
    const yPlaceholder = push(Number(year));
    dateClauses.push(`EXTRACT(YEAR FROM ${tsExpr})::int = ${yPlaceholder}::int`);
  }
  if (month) {
    const mPlaceholder = push(Number(month));
    dateClauses.push(`EXTRACT(MONTH FROM ${tsExpr})::int = ${mPlaceholder}::int`);
  }

  return {
    tsExpr,
    whereWithoutDate,
    whereWithDate: dateClauses.join(" AND "),
    paramsWithoutDate: params.slice(0, params.length - (year ? 1 : 0) - (month ? 1 : 0)),
    paramsWithDate: params,
  };
}

function buildYearMonthTreeFromFacets(facetRows, sort = "newest") {
  const byYear = new Map();
  for (const row of facetRows) {
    const y = Number(row.year);
    const m = Number(row.month);
    const count = Number(row.count) || 0;
    if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12 || count <= 0) continue;
    if (!byYear.has(y)) {
      byYear.set(y, { year: y, count: 0, months: [] });
    }
    const yEntry = byYear.get(y);
    yEntry.count += count;
    yEntry.months.push({
      month: m,
      monthName: MONTH_NAMES[m - 1],
      count,
    });
  }

  const dir = sort === "oldest" ? 1 : -1;
  const years = [...byYear.values()].sort((a, b) => (a.year - b.year) * dir);
  for (const y of years) {
    y.months.sort((a, b) => (a.month - b.month) * dir);
  }
  return years;
}

function serializeHistoryJob(job, actor, isAdmin) {
  const createdAt = getCreationTimestamp(job);
  const visibility = job.visibility || (job.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL);
  const createdByRole = job.created_by_role || (job.owner_user_id ? CREATOR_ROLE.USER : CREATOR_ROLE.ADMIN);
  const isOwner =
    (job.owner_user_id != null && Number(job.owner_user_id) === Number(actor.id)) ||
    (job.created_by_user_id != null &&
      Number(job.created_by_user_id) === Number(actor.id) &&
      createdByRole === CREATOR_ROLE.USER);

  return {
    id: Number(job.id),
    title: job.title,
    company: job.companies?.name || job.company || "Unknown company",
    location: job.location || null,
    remoteType: job.remote_type || null,
    experienceLevel: job.experience_level || null,
    jobType: job.job_type || null,
    salaryText: job.salary_text || null,
    visibility,
    createdByRole,
    sourceType: job.source_type || "DISCOVERY",
    sourceName: job.job_sources?.name || null,
    platform: job.platform || null,
    sourceUrl: job.source_url || null,
    status: job.status || "new",
    createdAt: createdAt.toISOString(),
    postedAt: job.posted_at ? new Date(job.posted_at).toISOString() : null,
    deletedAt: job.deleted_at ? new Date(job.deleted_at).toISOString() : null,
    deletionReason: isAdmin ? job.deletion_reason || null : null,
    isOwner,
    ownerLabel:
      visibility === VISIBILITY.GLOBAL && createdByRole === CREATOR_ROLE.ADMIN
        ? "Admin / System"
        : isOwner
          ? "You"
          : job.owner?.name || job.createdBy?.name || "User",
    owner: isAdmin && job.owner
      ? { id: job.owner.id, name: job.owner.name, email: job.owner.email }
      : null,
    createdBy: isAdmin && job.createdBy
      ? { id: job.createdBy.id, name: job.createdBy.name, email: job.createdBy.email, role: job.createdBy.role }
      : null,
    canDelete: !job.deleted_at && canDeleteJob(actor, job),
    canRestore: isAdmin && Boolean(job.deleted_at),
  };
}

function groupSerializedJobs(jobs, facetsYears, sort = "newest") {
  const facetCountByYear = new Map();
  const facetCountByMonth = new Map();
  for (const y of facetsYears) {
    facetCountByYear.set(y.year, y.count);
    for (const m of y.months) {
      facetCountByMonth.set(`${y.year}-${m.month}`, m.count);
    }
  }

  const yearMap = new Map();
  for (const job of jobs) {
    const d = new Date(job.createdAt);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    if (!yearMap.has(y)) {
      yearMap.set(y, {
        year: y,
        totalCount: facetCountByYear.get(y) ?? 0,
        monthsMap: new Map(),
      });
    }
    const yEntry = yearMap.get(y);
    if (!yEntry.monthsMap.has(m)) {
      yEntry.monthsMap.set(m, {
        month: m,
        monthName: MONTH_NAMES[m - 1],
        totalCount: facetCountByMonth.get(`${y}-${m}`) ?? 0,
        jobs: [],
      });
    }
    yEntry.monthsMap.get(m).jobs.push(job);
  }

  const dir = sort === "oldest" ? 1 : -1;
  return [...yearMap.values()]
    .sort((a, b) => (a.year - b.year) * dir)
    .map((yEntry) => ({
      year: yEntry.year,
      totalCount: yEntry.totalCount || [...yEntry.monthsMap.values()].reduce((s, m) => s + m.jobs.length, 0),
      months: [...yEntry.monthsMap.values()]
        .sort((a, b) => (a.month - b.month) * dir)
        .map((mEntry) => ({
          month: mEntry.month,
          monthName: mEntry.monthName,
          totalCount: mEntry.totalCount || mEntry.jobs.length,
          jobs: mEntry.jobs,
        })),
    }));
}

async function getJobHistory(options, db = prisma) {
  const actor = { id: Number(options.userId), role: options.role };
  const isAdmin = isAdminRole(actor.role);
  const showDeleted = isAdmin && (options.onlyDeleted === true || options.onlyDeleted === "true");
  const search = typeof (options.search ?? options.q) === "string" ? (options.search ?? options.q).trim().slice(0, 120) : "";
  const year = parsePositiveInt(options.year);
  const monthRaw = parsePositiveInt(options.month);
  const month = monthRaw && monthRaw >= 1 && monthRaw <= 12 ? monthRaw : null;
  const visibilityRaw = typeof options.visibility === "string" ? options.visibility.trim().toUpperCase() : "";
  const visibility = [VISIBILITY.GLOBAL, VISIBILITY.PRIVATE].includes(visibilityRaw) ? visibilityRaw : "";
  const ownerId = isAdmin ? parsePositiveInt(options.ownerId) : null;
  const sourceTypeRaw = typeof options.sourceType === "string" ? options.sourceType.trim().toUpperCase() : "";
  const sourceType = ["MANUAL", "EMAIL", "BROWSER_EXTENSION", "DISCOVERY"].includes(sourceTypeRaw) ? sourceTypeRaw : "";
  const sort = String(options.sort || "newest").toLowerCase() === "oldest" ? "oldest" : "newest";
  const page = parsePositiveInt(options.page) || 1;
  const pageSize = Math.min(100, parsePositiveInt(options.pageSize) || 25);

  // Fast PostgreSQL path: uses SQL GROUP BY & FILTER for facets and stats without loading all rows.
  if (db && typeof db.$queryRawUnsafe === "function") {
    const sqlCtx = buildSqlFilters({
      userId: actor.id,
      isAdmin,
      showDeleted,
      search,
      visibility,
      ownerId,
      sourceType,
      year,
      month,
    });

    const now = new Date();
    const curYear = now.getUTCFullYear();
    const curMonth = now.getUTCMonth() + 1;

    const authOnlyWhere = isAdmin
      ? "j.status IS DISTINCT FROM 'duplicate'"
      : `j.status IS DISTINCT FROM 'duplicate' AND ((j.visibility = 'GLOBAL' AND j.owner_user_id IS NULL) OR j.owner_user_id = $1::int)`;
    const authParams = isAdmin ? [] : [actor.id];
    const statsTs = "COALESCE(j.created_at, j.scraped_at, now()) AT TIME ZONE 'UTC'";

    const orderDir = sort === "oldest" ? "ASC" : "DESC";
    const limitPlaceholder = `$${sqlCtx.paramsWithDate.length + 1}`;
    const offsetPlaceholder = `$${sqlCtx.paramsWithDate.length + 2}`;

    const [facetRows, countRows, statsRows, idRows, ownerRows] = await Promise.all([
      db.$queryRawUnsafe(
        `SELECT
           EXTRACT(YEAR FROM ${sqlCtx.tsExpr})::int AS year,
           EXTRACT(MONTH FROM ${sqlCtx.tsExpr})::int AS month,
           COUNT(*)::int AS count
         FROM jobs j
         LEFT JOIN companies c ON c.id = j.company_id
         WHERE ${sqlCtx.whereWithoutDate}
         GROUP BY 1, 2
         ORDER BY 1 DESC, 2 DESC`,
        ...sqlCtx.paramsWithoutDate,
      ),
      db.$queryRawUnsafe(
        `SELECT COUNT(*)::int AS total
         FROM jobs j
         LEFT JOIN companies c ON c.id = j.company_id
         WHERE ${sqlCtx.whereWithDate}`,
        ...sqlCtx.paramsWithDate,
      ),
      db.$queryRawUnsafe(
        `SELECT
           COUNT(*) FILTER (WHERE j.deleted_at IS NULL)::int AS total_active,
           COUNT(*) FILTER (WHERE j.deleted_at IS NULL AND j.visibility = 'GLOBAL')::int AS total_global,
           COUNT(*) FILTER (WHERE j.deleted_at IS NULL AND j.visibility = 'PRIVATE')::int AS total_private,
           COUNT(*) FILTER (
             WHERE j.deleted_at IS NULL
               AND EXTRACT(YEAR FROM ${statsTs})::int = ${curYear}
               AND EXTRACT(MONTH FROM ${statsTs})::int = ${curMonth}
           )::int AS this_month,
           COUNT(*) FILTER (
             WHERE j.deleted_at IS NULL
               AND EXTRACT(YEAR FROM ${statsTs})::int = ${curYear}
           )::int AS this_year,
           COUNT(*) FILTER (WHERE j.deleted_at IS NOT NULL)::int AS deleted_count
         FROM jobs j
         WHERE ${authOnlyWhere}`,
        ...authParams,
      ),
      db.$queryRawUnsafe(
        `SELECT j.id
         FROM jobs j
         LEFT JOIN companies c ON c.id = j.company_id
         WHERE ${sqlCtx.whereWithDate}
         ORDER BY COALESCE(j.created_at, j.scraped_at, now()) ${orderDir}, j.id ${orderDir}
         LIMIT ${limitPlaceholder}::int OFFSET ${offsetPlaceholder}::int`,
        ...sqlCtx.paramsWithDate,
        pageSize,
        (page - 1) * pageSize,
      ),
      isAdmin
        ? db.$queryRawUnsafe(
            `SELECT DISTINCT u.id, u.name, u.email, u.role
             FROM users u
             WHERE EXISTS (
               SELECT 1 FROM jobs j
                WHERE (j.owner_user_id = u.id OR j.created_by_user_id = u.id)
                  AND j.deleted_at IS NULL
                  AND j.status IS DISTINCT FROM 'duplicate'
             )
             ORDER BY u.name ASC, u.id ASC`,
          )
        : Promise.resolve([]),
    ]);

    const pageIds = idRows.map((r) => BigInt(r.id));
    const pageRowsRaw = pageIds.length
      ? await db.jobs.findMany({
          where: { id: { in: pageIds } },
          include: {
            companies: { select: { name: true } },
            job_sources: { select: { name: true, scope: true } },
            owner: { select: { id: true, name: true, email: true } },
            createdBy: { select: { id: true, name: true, email: true, role: true } },
          },
        })
      : [];

    const byId = new Map(pageRowsRaw.map((r) => [String(r.id), r]));
    const orderedRows = pageIds.map((id) => byId.get(String(id))).filter(Boolean);
    const serialized = orderedRows.map((j) => serializeHistoryJob(j, actor, isAdmin));
    const facetsYears = buildYearMonthTreeFromFacets(facetRows, sort);
    const total = Number(countRows[0]?.total || 0);
    const statsRow = statsRows[0] || {};

    return {
      data: serialized,
      grouped: groupSerializedJobs(serialized, facetsYears, sort),
      facets: {
        years: facetsYears,
        owners: isAdmin
          ? ownerRows.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role }))
          : [],
      },
      stats: {
        totalActiveJobs: Number(statsRow.total_active || 0),
        totalGlobalJobs: Number(statsRow.total_global || 0),
        totalPrivateJobs: Number(statsRow.total_private || 0),
        jobsThisMonth: Number(statsRow.this_month || 0),
        jobsThisYear: Number(statsRow.this_year || 0),
        deletedJobsCount: isAdmin ? Number(statsRow.deleted_count || 0) : null,
      },
      meta: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        sort,
        isAdmin,
        onlyDeleted: showDeleted,
      },
    };
  }

  // Fallback path for in-memory Prisma mocks (tests) where $queryRawUnsafe is absent.
  const baseWhere = {
    status: { not: "duplicate" },
    ...(isAdmin
      ? {}
      : {
          OR: [
            { visibility: VISIBILITY.GLOBAL, owner_user_id: null },
            { owner_user_id: actor.id },
          ],
        }),
  };

  const allScoped = await db.jobs.findMany({
    where: baseWhere,
    include: {
      companies: { select: { name: true } },
      job_sources: { select: { name: true, scope: true } },
      owner: { select: { id: true, name: true, email: true } },
      createdBy: { select: { id: true, name: true, email: true, role: true } },
    },
  });

  const now = new Date();
  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth() + 1;
  const activeScoped = allScoped.filter((j) => j.deleted_at == null);
  const deletedScoped = allScoped.filter((j) => j.deleted_at != null);

  const stats = {
    totalActiveJobs: activeScoped.length,
    totalGlobalJobs: activeScoped.filter((j) => (j.visibility || (j.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL)) === VISIBILITY.GLOBAL).length,
    totalPrivateJobs: activeScoped.filter((j) => (j.visibility || (j.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL)) === VISIBILITY.PRIVATE).length,
    jobsThisMonth: activeScoped.filter((j) => {
      const d = getCreationTimestamp(j);
      return d.getUTCFullYear() === curYear && d.getUTCMonth() + 1 === curMonth;
    }).length,
    jobsThisYear: activeScoped.filter((j) => getCreationTimestamp(j).getUTCFullYear() === curYear).length,
    deletedJobsCount: isAdmin ? deletedScoped.length : null,
  };

  const pool = showDeleted ? deletedScoped : activeScoped;
  const searchLower = search.toLowerCase();

  const filteredWithoutDate = pool.filter((j) => {
    const vis = j.visibility || (j.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL);
    if (visibility && vis !== visibility) return false;
    if (ownerId && Number(j.owner_user_id) !== ownerId && Number(j.created_by_user_id) !== ownerId) return false;
    if (sourceType && (j.source_type || "DISCOVERY") !== sourceType) return false;
    if (searchLower) {
      const hay = `${j.title || ""} ${j.companies?.name || j.company || ""} ${j.location || ""}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    return true;
  });

  const facetCounts = new Map();
  for (const j of filteredWithoutDate) {
    const d = getCreationTimestamp(j);
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`;
    facetCounts.set(key, (facetCounts.get(key) || 0) + 1);
  }
  const facetRows = [...facetCounts.entries()].map(([k, count]) => {
    const [y, m] = k.split("-").map(Number);
    return { year: y, month: m, count };
  });
  const facetsYears = buildYearMonthTreeFromFacets(facetRows, sort);

  const filteredWithDate = filteredWithoutDate.filter((j) => {
    const d = getCreationTimestamp(j);
    if (year && d.getUTCFullYear() !== year) return false;
    if (month && d.getUTCMonth() + 1 !== month) return false;
    return true;
  });

  filteredWithDate.sort((a, b) => {
    const diff = getCreationTimestamp(a).getTime() - getCreationTimestamp(b).getTime();
    if (diff !== 0) return sort === "oldest" ? diff : -diff;
    return sort === "oldest" ? Number(a.id) - Number(b.id) : Number(b.id) - Number(a.id);
  });

  const total = filteredWithDate.length;
  const skip = (page - 1) * pageSize;
  const pageItems = filteredWithDate.slice(skip, skip + pageSize).map((j) => serializeHistoryJob(j, actor, isAdmin));

  const ownersMap = new Map();
  if (isAdmin) {
    for (const j of activeScoped) {
      const candidate = j.owner || j.createdBy;
      if (candidate && candidate.id && !ownersMap.has(candidate.id)) {
        ownersMap.set(candidate.id, {
          id: candidate.id,
          name: candidate.name || candidate.email || `User #${candidate.id}`,
          email: candidate.email || null,
          role: candidate.role || "user",
        });
      }
    }
  }

  return {
    data: pageItems,
    grouped: groupSerializedJobs(pageItems, facetsYears, sort),
    facets: {
      years: facetsYears,
      owners: [...ownersMap.values()],
    },
    stats,
    meta: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      sort,
      isAdmin,
      onlyDeleted: showDeleted,
    },
  };
}

async function writeDeletionAudit(tx, entry) {
  if (tx?.jobDeletionLog && typeof tx.jobDeletionLog.create === "function") {
    try {
      await tx.jobDeletionLog.create({ data: entry });
    } catch (err) {
      console.warn("[jobHistory] deletion audit log skipped:", err?.message);
    }
  }
}

async function softDeleteJob({ jobId, actor, reason = null, deletionType = "SOFT_DELETE" }, db = prisma) {
  const parsedId = parsePositiveInt(jobId);
  if (!parsedId) {
    throw new JobActionError(400, "Invalid job id", "invalid_job_id");
  }
  if (!actor || !actor.id) {
    throw new JobActionError(401, "Authentication required", "unauthorized");
  }

  const cleanReason = typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 255) : null;
  const actorIsAdmin = isAdminRole(actor.role);
  const now = new Date();

  return runInTx(db, async (tx) => {
    const existing = await tx.jobs.findUnique({
      where: { id: BigInt(parsedId) },
      include: { companies: { select: { name: true } } },
    });

    if (!existing) {
      throw new JobActionError(404, "Job not found", "job_not_found");
    }

    if (existing.deleted_at != null) {
      throw new JobActionError(404, "Job not found or already deleted", "already_deleted");
    }

    if (!canDeleteJob(actor, existing)) {
      throw new JobActionError(
        403,
        "You do not have permission to delete this job",
        "forbidden_job_delete",
      );
    }

    if (tx.applications && typeof tx.applications.count === "function") {
      const inflight = await tx.applications.count({
        where: { job_id: existing.id, status: { in: IN_FLIGHT_APP_STATUSES } },
      });
      if (inflight > 0) {
        throw new JobActionError(
          409,
          "An application for this job is currently queued or running. Wait for it to finish, then delete.",
          "application_in_flight",
        );
      }
    }

    const updated = await tx.jobs.updateMany({
      where: { id: existing.id, deleted_at: null },
      data: {
        deleted_at: now,
        deleted_by: Number(actor.id),
        deletion_reason: cleanReason,
      },
    });

    if (!updated || updated.count === 0) {
      throw new JobActionError(404, "Job not found or already deleted", "already_deleted");
    }

    // Soft-delete duplicate marker rows attached to this canonical job when authorized.
    const dupWhere = {
      canonical_job_id: existing.id,
      id: { not: existing.id },
      deleted_at: null,
      ...(actorIsAdmin ? {} : { owner_user_id: Number(actor.id) }),
    };
    await tx.jobs.updateMany({
      where: dupWhere,
      data: {
        deleted_at: now,
        deleted_by: Number(actor.id),
        deletion_reason: cleanReason,
      },
    });

    // If a private job owned by a user is deleted by that owner, soft-delete their linked trackedJob too
    // so Applied Jobs and Analytics remain consistent. Global admin-deleted jobs never delete users'
    // tracked application logs.
    if (
      existing.visibility === VISIBILITY.PRIVATE &&
      existing.owner_user_id != null &&
      (!actorIsAdmin || Number(existing.owner_user_id) === Number(actor.id)) &&
      tx.trackedJob &&
      typeof tx.trackedJob.updateMany === "function"
    ) {
      await tx.trackedJob.updateMany({
        where: {
          userId: Number(existing.owner_user_id),
          engineJobId: existing.id,
          deletedAt: null,
        },
        data: {
          deletedAt: now,
          deletedBy: Number(actor.id),
          deletionReason: cleanReason,
        },
      });
    }

    await writeDeletionAudit(tx, {
      jobId: existing.id,
      trackedJobId: null,
      deletedByUserId: Number(actor.id),
      deletedByRole: actorIsAdmin ? "ADMIN" : "USER",
      deletionType,
      jobVisibility: existing.visibility || (existing.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL),
      jobOwnerUserId: existing.owner_user_id ?? null,
      jobTitle: existing.title ? String(existing.title).slice(0, 255) : null,
      companyName: existing.companies?.name ? String(existing.companies.name).slice(0, 255) : null,
      reason: cleanReason,
      deletedAt: now,
    });

    await logSystemActivity(
      {
        actorUserId: Number(actor.id),
        actorRole: actorIsAdmin ? "ADMIN" : "USER",
        action: "job_soft_deleted",
        targetType: "job",
        targetId: String(existing.id),
        summary: `${actorIsAdmin ? "Admin" : "User"} soft-deleted ${String(existing.visibility || "GLOBAL").toLowerCase()} job "${existing.title}"`,
      },
      tx,
    );

    return {
      id: Number(existing.id),
      title: existing.title,
      company: existing.companies?.name || null,
      visibility: existing.visibility || (existing.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL),
      deletedAt: now.toISOString(),
      softDeleted: true,
    };
  });
}

async function bulkSoftDeleteJobs({ ids, actor, reason = null }, db = prisma) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new JobActionError(400, "Provide at least one job id to delete", "invalid_bulk_ids");
  }
  const uniqueIds = [...new Set(ids.map(parsePositiveInt))].slice(0, 50);
  if (uniqueIds.some((v) => v === null)) {
    throw new JobActionError(400, "All job ids must be valid positive integers", "invalid_bulk_ids");
  }

  const deleted = [];
  const failed = [];

  for (const id of uniqueIds) {
    try {
      const res = await softDeleteJob(
        { jobId: id, actor, reason, deletionType: "BULK_SOFT_DELETE" },
        db,
      );
      deleted.push(res);
    } catch (err) {
      failed.push({
        id,
        status: err instanceof JobActionError ? err.status : 500,
        code: err instanceof JobActionError ? err.code : "delete_failed",
        message: err instanceof JobActionError ? err.message : "Failed to delete job",
      });
    }
  }

  return {
    deleted,
    failed,
    summary: {
      requestedCount: uniqueIds.length,
      deletedCount: deleted.length,
      failedCount: failed.length,
    },
  };
}

async function restoreSoftDeletedJob({ jobId, actor }, db = prisma) {
  if (!actor || !isAdminRole(actor.role)) {
    throw new JobActionError(403, "Administrator access required", "admin_required");
  }
  const parsedId = parsePositiveInt(jobId);
  if (!parsedId) {
    throw new JobActionError(400, "Invalid job id", "invalid_job_id");
  }

  return runInTx(db, async (tx) => {
    const existing = await tx.jobs.findUnique({
      where: { id: BigInt(parsedId) },
      include: { companies: { select: { name: true } } },
    });

    if (!existing) {
      throw new JobActionError(404, "Job not found", "job_not_found");
    }
    if (existing.deleted_at == null) {
      throw new JobActionError(409, "Job is already active", "job_not_deleted");
    }

    if (existing.source_id != null && existing.external_job_id) {
      const conflict = await tx.jobs.findFirst({
        where: {
          id: { not: existing.id },
          source_id: existing.source_id,
          external_job_id: existing.external_job_id,
          owner_user_id: existing.owner_user_id ?? null,
          deleted_at: null,
        },
        select: { id: true },
      });
      if (conflict) {
        throw new JobActionError(
          409,
          "An active job with the same external source ID already exists.",
          "restore_conflict",
        );
      }
    }

    const prevDeletedAt = existing.deleted_at;
    await tx.jobs.update({
      where: { id: existing.id },
      data: {
        deleted_at: null,
        deleted_by: null,
        deletion_reason: null,
      },
    });

    if (
      existing.visibility === VISIBILITY.PRIVATE &&
      existing.owner_user_id != null &&
      tx.trackedJob &&
      typeof tx.trackedJob.updateMany === "function"
    ) {
      await tx.trackedJob.updateMany({
        where: {
          userId: Number(existing.owner_user_id),
          engineJobId: existing.id,
          deletedAt: prevDeletedAt,
        },
        data: {
          deletedAt: null,
          deletedBy: null,
          deletionReason: null,
        },
      });
    }

    await writeDeletionAudit(tx, {
      jobId: existing.id,
      trackedJobId: null,
      deletedByUserId: Number(actor.id),
      deletedByRole: "ADMIN",
      deletionType: "RESTORE",
      jobVisibility: existing.visibility || (existing.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL),
      jobOwnerUserId: existing.owner_user_id ?? null,
      jobTitle: existing.title ? String(existing.title).slice(0, 255) : null,
      companyName: existing.companies?.name ? String(existing.companies.name).slice(0, 255) : null,
      reason: "Restored by administrator",
      deletedAt: new Date(),
    });

    await logSystemActivity(
      {
        actorUserId: Number(actor.id),
        actorRole: "ADMIN",
        action: "job_restored",
        targetType: "job",
        targetId: String(existing.id),
        summary: `Admin restored job "${existing.title}"`,
      },
      tx,
    );

    return {
      id: Number(existing.id),
      title: existing.title,
      restored: true,
    };
  });
}

async function getDeletionAuditLogs({ page = 1, pageSize = 25 }, db = prisma) {
  const p = parsePositiveInt(page) || 1;
  const ps = Math.min(100, parsePositiveInt(pageSize) || 25);
  if (!db?.jobDeletionLog || typeof db.jobDeletionLog.findMany !== "function") {
    return { data: [], meta: { page: p, pageSize: ps, total: 0, totalPages: 1 } };
  }

  const [total, rows] = await Promise.all([
    db.jobDeletionLog.count(),
    db.jobDeletionLog.findMany({
      include: {
        deletedBy: { select: { id: true, name: true, email: true, role: true } },
      },
      orderBy: { deletedAt: "desc" },
      skip: (p - 1) * ps,
      take: ps,
    }),
  ]);

  return {
    data: rows.map((r) => ({
      id: r.id,
      jobId: r.jobId != null ? Number(r.jobId) : null,
      trackedJobId: r.trackedJobId ?? null,
      deletedByUserId: r.deletedByUserId ?? null,
      deletedByRole: r.deletedByRole,
      actor: r.deletedBy
        ? { id: r.deletedBy.id, name: r.deletedBy.name, email: r.deletedBy.email, role: r.deletedBy.role }
        : null,
      deletionType: r.deletionType,
      jobVisibility: r.jobVisibility,
      jobOwnerUserId: r.jobOwnerUserId ?? null,
      jobTitle: r.jobTitle || null,
      companyName: r.companyName || null,
      reason: r.reason || null,
      deletedAt: r.deletedAt ? new Date(r.deletedAt).toISOString() : null,
    })),
    meta: {
      page: p,
      pageSize: ps,
      total,
      totalPages: Math.max(1, Math.ceil(total / ps)),
    },
  };
}

module.exports = {
  MONTH_NAMES,
  JobActionError,
  parsePositiveInt,
  canDeleteJob,
  canViewJob,
  getJobHistory,
  softDeleteJob,
  bulkSoftDeleteJobs,
  restoreSoftDeletedJob,
  getDeletionAuditLogs,
  writeDeletionAudit,
};
