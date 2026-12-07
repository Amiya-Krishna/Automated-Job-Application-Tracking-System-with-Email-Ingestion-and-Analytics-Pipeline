const prisma = require("../lib/prisma");
const { isAdminRole, VISIBILITY, CREATOR_ROLE } = require("./visibility");
const { logSystemActivity } = require("./systemActivityService");
const { classifyJobInformation } = require("./jobClassifier");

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
const DELETION_RETENTION_DAYS = 30;
const DELETION_RETENTION_MS = DELETION_RETENTION_DAYS * 24 * 60 * 60 * 1000;

class JobActionError extends Error {
  constructor(status, message, code = "job_action_error", extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

const DEFAULT_TX_OPTIONS = {
  maxWait: Math.max(5000, Number(process.env.PRISMA_TX_MAX_WAIT_MS) || 15000),
  timeout: Math.max(10000, Number(process.env.PRISMA_TX_TIMEOUT_MS) || 30000),
};

async function runInTx(db, fn, txOptions = {}) {
  if (db && typeof db.$transaction === "function") {
    return db.$transaction(fn, { ...DEFAULT_TX_OPTIONS, ...txOptions });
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

function getRetentionDeadline(deletedAt) {
  if (!deletedAt) return null;
  const d = new Date(deletedAt);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.getTime() + DELETION_RETENTION_MS).toISOString();
}

function getRetentionCutoffDate(now = new Date()) {
  const current = now instanceof Date ? now : new Date(now);
  return new Date(current.getTime() - DELETION_RETENTION_MS);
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
    if (showDeleted) {
      clauses.push(
        `(((j.owner_user_id = ${uidPlaceholder}::int) OR (j.created_by_user_id = ${uidPlaceholder}::int AND j.created_by_role = 'USER')) AND NOT (j.visibility = 'GLOBAL' AND COALESCE(j.created_by_role, 'ADMIN') <> 'USER'))`,
      );
    } else {
      clauses.push(
        `((j.visibility = 'GLOBAL' AND j.owner_user_id IS NULL) OR j.owner_user_id = ${uidPlaceholder}::int)`,
      );
    }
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

  const companyName = job.companies?.name || job.company || "Unknown company";
  const classified = classifyJobInformation({
    title: job.title,
    company: companyName,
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

  const base = {
    id: Number(job.id),
    title: job.title,
    company: companyName,
    location: job.location || null,
    remoteType: job.remote_type || classified.workArrangement || null,
    workArrangement: classified.workArrangement || null,
    experienceLevel: job.experience_level || classified.experienceLevel || null,
    jobType: job.job_type || classified.employmentType || null,
    employmentType: classified.employmentType || job.job_type || null,
    salaryText: job.salary_text || classified.compensation || null,
    compensation: classified.compensation || job.salary_text || null,
    skills: classified.skills,
    applicationDeadline: classified.applicationDeadline,
    structuredDetails: classified.structuredDetails,
    visibility,
    platform: job.platform || null,
    sourceUrl: job.source_url || null,
    status: job.status || "new",
    createdAt: createdAt.toISOString(),
    postedAt: job.posted_at ? new Date(job.posted_at).toISOString() : null,
    deletedAt: job.deleted_at ? new Date(job.deleted_at).toISOString() : null,
    permanentDeleteAt: job.deleted_at ? getRetentionDeadline(job.deleted_at) : null,
    deletionReason: isAdmin || canDeleteJob(actor, job) ? job.deletion_reason || null : null,
    isOwner,
    // Keep internal provenance strictly for Admin dashboards/audits, never user-facing discovery cards.
    createdByRole: isAdmin ? createdByRole : null,
    sourceType: isAdmin ? job.source_type || "DISCOVERY" : null,
    sourceName: isAdmin ? job.job_sources?.name || null : null,
    ownerLabel: isAdmin
      ? visibility === VISIBILITY.GLOBAL && createdByRole === CREATOR_ROLE.ADMIN
        ? "Admin / System"
        : isOwner
          ? "You"
          : job.owner?.name || job.createdBy?.name || "User"
      : null,
    owner: isAdmin && job.owner
      ? { id: job.owner.id, name: job.owner.name, email: job.owner.email }
      : null,
    createdBy: isAdmin && job.createdBy
      ? { id: job.createdBy.id, name: job.createdBy.name, email: job.createdBy.email, role: job.createdBy.role }
      : null,
    canDelete: !job.deleted_at && canDeleteJob(actor, job),
    canRestore: Boolean(job.deleted_at) && canDeleteJob(actor, job),
    canPermanentDelete: Boolean(job.deleted_at) && canDeleteJob(actor, job),
  };

  return base;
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
  const showDeleted = options.onlyDeleted === true || options.onlyDeleted === "true";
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
      : "j.status IS DISTINCT FROM 'duplicate' AND ((j.visibility = 'GLOBAL' AND j.owner_user_id IS NULL) OR j.owner_user_id = $1::int OR (j.created_by_user_id = $1::int AND j.created_by_role = 'USER'))";
    const authParams = isAdmin ? [] : [actor.id];
    const statsTs = "COALESCE(j.created_at, j.scraped_at, now()) AT TIME ZONE 'UTC'";
    const activeScopeFilter = isAdmin
      ? "j.deleted_at IS NULL"
      : "j.deleted_at IS NULL AND ((j.visibility = 'GLOBAL' AND j.owner_user_id IS NULL) OR j.owner_user_id = $1::int)";
    const deletedCountFilter = isAdmin
      ? "j.deleted_at IS NOT NULL"
      : "j.deleted_at IS NOT NULL AND ((j.owner_user_id = $1::int) OR (j.created_by_user_id = $1::int AND j.created_by_role = 'USER')) AND NOT (j.visibility = 'GLOBAL' AND COALESCE(j.created_by_role, 'ADMIN') <> 'USER')";

    const orderDir = sort === "oldest" ? "ASC" : "DESC";
    const limitPlaceholder = `$${sqlCtx.paramsWithDate.length + 1}`;
    const offsetPlaceholder = `$${sqlCtx.paramsWithDate.length + 2}`;

    const [facetRows, countRows, statsRows] = await Promise.all([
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
           COUNT(*) FILTER (WHERE ${activeScopeFilter})::int AS total_active,
           COUNT(*) FILTER (WHERE ${activeScopeFilter} AND j.visibility = 'GLOBAL')::int AS total_global,
           COUNT(*) FILTER (WHERE ${activeScopeFilter} AND j.visibility = 'PRIVATE')::int AS total_private,
           COUNT(*) FILTER (
             WHERE ${activeScopeFilter}
               AND EXTRACT(YEAR FROM ${statsTs})::int = ${curYear}
               AND EXTRACT(MONTH FROM ${statsTs})::int = ${curMonth}
           )::int AS this_month,
           COUNT(*) FILTER (
             WHERE ${activeScopeFilter}
               AND EXTRACT(YEAR FROM ${statsTs})::int = ${curYear}
           )::int AS this_year,
           COUNT(*) FILTER (WHERE ${deletedCountFilter})::int AS deleted_count
         FROM jobs j
         WHERE ${authOnlyWhere}`,
        ...authParams,
      ),
    ]);

    const [idRows, ownerRows] = await Promise.all([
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
        deletedJobsCount: Number(statsRow.deleted_count || 0),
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
            { created_by_user_id: actor.id, created_by_role: CREATOR_ROLE.USER },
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
  const activeScoped = allScoped.filter(
    (j) =>
      j.deleted_at == null &&
      (isAdmin ||
        ((j.visibility || (j.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL)) === VISIBILITY.GLOBAL &&
          j.owner_user_id == null) ||
        Number(j.owner_user_id) === actor.id),
  );
  const deletedScoped = allScoped.filter((j) => j.deleted_at != null && (isAdmin || canDeleteJob(actor, j)));

  const stats = {
    totalActiveJobs: activeScoped.length,
    totalGlobalJobs: activeScoped.filter((j) => (j.visibility || (j.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL)) === VISIBILITY.GLOBAL).length,
    totalPrivateJobs: activeScoped.filter((j) => (j.visibility || (j.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL)) === VISIBILITY.PRIVATE).length,
    jobsThisMonth: activeScoped.filter((j) => {
      const d = getCreationTimestamp(j);
      return d.getUTCFullYear() === curYear && d.getUTCMonth() + 1 === curMonth;
    }).length,
    jobsThisYear: activeScoped.filter((j) => getCreationTimestamp(j).getUTCFullYear() === curYear).length,
    deletedJobsCount: deletedScoped.length,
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
  if (!actor || !actor.id) {
    throw new JobActionError(401, "Authentication required", "unauthorized");
  }
  const parsedId = parsePositiveInt(jobId);
  if (!parsedId) {
    throw new JobActionError(400, "Invalid job id", "invalid_job_id");
  }
  const actorIsAdmin = isAdminRole(actor.role);

  return runInTx(db, async (tx) => {
    if (typeof tx.$queryRawUnsafe === "function") {
      await tx.$queryRawUnsafe("SELECT id FROM jobs WHERE id = $1::bigint FOR UPDATE", BigInt(parsedId));
    }

    const existing = await tx.jobs.findUnique({
      where: { id: BigInt(parsedId) },
      include: { companies: { select: { name: true } } },
    });

    if (!existing) {
      throw new JobActionError(404, "Job not found", "job_not_found");
    }
    if (!canDeleteJob(actor, existing)) {
      throw new JobActionError(
        403,
        "You do not have permission to restore this job",
        "forbidden_job_restore",
      );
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

    const restoredRows = await tx.jobs.updateMany({
      where: { id: existing.id, deleted_at: { not: null } },
      data: {
        deleted_at: null,
        deleted_by: null,
        deletion_reason: null,
      },
    });
    if (!restoredRows || restoredRows.count === 0) {
      throw new JobActionError(409, "Job is already active", "job_not_deleted");
    }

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
          deletedAt: { not: null },
        },
        data: {
          deletedAt: null,
          deletedBy: null,
          deletionReason: null,
        },
      });
    }

    const actorRoleLabel = actorIsAdmin ? "ADMIN" : "USER";
    await writeDeletionAudit(tx, {
      jobId: existing.id,
      trackedJobId: null,
      deletedByUserId: Number(actor.id),
      deletedByRole: actorRoleLabel,
      deletionType: "RESTORE",
      jobVisibility: existing.visibility || (existing.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL),
      jobOwnerUserId: existing.owner_user_id ?? null,
      jobTitle: existing.title ? String(existing.title).slice(0, 255) : null,
      companyName: existing.companies?.name ? String(existing.companies.name).slice(0, 255) : null,
      reason: actorIsAdmin ? "Restored by administrator" : "Restored by owner",
      deletedAt: new Date(),
    });

    await logSystemActivity(
      {
        actorUserId: Number(actor.id),
        actorRole: actorRoleLabel,
        action: "job_restored",
        targetType: "job",
        targetId: String(existing.id),
        summary: `${actorIsAdmin ? "Admin" : "User"} restored job "${existing.title}"`,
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

/**
 * Shared transactional hard-delete helper used by both manual permanent deletion and
 * the automated 30-day retention cleanup. Preserves unrelated global/other-user records
 * and clears self/cross-row `canonical_job_id` links before deleting from `jobs`.
 */
async function hardDeleteJobRecords(
  tx,
  records,
  {
    actor = null,
    reason = null,
    deletionType = "PERMANENT_DELETE",
    isSystemCleanup = false,
    cutoffDate = null,
  } = {},
) {
  if (!Array.isArray(records) || records.length === 0) {
    return { deletedJobs: 0, deletedTrackedJobs: 0 };
  }

  let eligibleRecords = records;
  const candidateIds = eligibleRecords.map((r) => r.id);

  if (tx.applications && typeof tx.applications.count === "function") {
    if (!isSystemCleanup) {
      const inflight = await tx.applications.count({
        where: { job_id: { in: candidateIds }, status: { in: IN_FLIGHT_APP_STATUSES } },
      });
      if (inflight > 0) {
        throw new JobActionError(
          409,
          "An application for this job is currently queued or running. Wait for it to finish, then delete.",
          "application_in_flight",
        );
      }
    } else if (typeof tx.applications.findMany === "function") {
      const busyApps = await tx.applications.findMany({
        where: { job_id: { in: candidateIds }, status: { in: IN_FLIGHT_APP_STATUSES } },
        select: { job_id: true },
      });
      if (busyApps.length > 0) {
        const busySet = new Set(busyApps.map((a) => String(a.job_id)));
        eligibleRecords = eligibleRecords.filter((r) => !busySet.has(String(r.id)));
        if (eligibleRecords.length === 0) {
          return { deletedJobs: 0, deletedTrackedJobs: 0 };
        }
      }
    }
  }

  const targetIds = eligibleRecords.map((r) => r.id);
  const targetIdSet = new Set(targetIds.map((id) => String(id)));
  const actorIsAdmin = actor ? isAdminRole(actor.role) : false;

  const dupWhere = {
    canonical_job_id: { in: targetIds },
    status: "duplicate",
    deleted_at: cutoffDate ? { not: null, lte: cutoffDate } : { not: null },
    ...(!isSystemCleanup && actor && !actorIsAdmin ? { owner_user_id: Number(actor.id) } : {}),
  };
  const dupesRaw = typeof tx.jobs.findMany === "function"
    ? await tx.jobs.findMany({ where: dupWhere, select: { id: true } })
    : [];
  const dupes = dupesRaw.filter((d) => !targetIdSet.has(String(d.id)));
  const allJobIds = [...new Set([...targetIds, ...dupes.map((d) => d.id)])];

  // Clear self/cross-row canonical_job_id references first (schema uses onDelete: NoAction).
  await tx.jobs.updateMany({
    where: { canonical_job_id: { in: allJobIds } },
    data: { canonical_job_id: null },
  });

  const deleteWhere = cutoffDate
    ? { id: { in: allJobIds }, deleted_at: { not: null, lte: cutoffDate } }
    : { id: { in: allJobIds }, deleted_at: { not: null } };
  const delResult = await tx.jobs.deleteMany({ where: deleteWhere });
  const deletedCount = delResult?.count || 0;

  // Verify which primary records were actually deleted (protects against any
  // concurrent restore interleaving in non-locking transaction mocks).
  const survivingRows =
    deletedCount < allJobIds.length && typeof tx.jobs.findMany === "function"
      ? await tx.jobs.findMany({ where: { id: { in: targetIds } }, select: { id: true } })
      : [];
  const survivingSet = new Set(survivingRows.map((r) => String(r.id)));
  const deletedPrimaryRecords = eligibleRecords.filter((r) => !survivingSet.has(String(r.id)));
  const deletedAllIds = allJobIds.filter((id) => !survivingSet.has(String(id)));

  // Safely clean up or unlink tracked_jobs only for jobs that were actually deleted.
  let deletedTrackedJobs = 0;
  if (tx.trackedJob && deletedAllIds.length > 0) {
    const privateRecords = deletedPrimaryRecords.filter((r) => r.owner_user_id != null);
    if (privateRecords.length && typeof tx.trackedJob.deleteMany === "function") {
      for (const priv of privateRecords) {
        const delTr = await tx.trackedJob.deleteMany({
          where: {
            userId: Number(priv.owner_user_id),
            engineJobId: priv.id,
            deletedAt: cutoffDate ? { not: null, lte: cutoffDate } : { not: null },
          },
        });
        deletedTrackedJobs += delTr?.count || 0;
      }
    }
    if (typeof tx.trackedJob.updateMany === "function") {
      await tx.trackedJob.updateMany({
        where: { engineJobId: { in: deletedAllIds } },
        data: { engineJobId: null },
      });
    }
  }

  if (deletedCount > 0 && deletedPrimaryRecords.length > 0) {
    const now = new Date();
    const actorRoleLabel = isSystemCleanup ? "SYSTEM" : actorIsAdmin ? "ADMIN" : "USER";
    const actorUserId = actor?.id ? Number(actor.id) : null;
    const cleanReason =
      typeof reason === "string" && reason.trim()
        ? reason.trim().slice(0, 255)
        : isSystemCleanup
          ? "Automatically permanently deleted after 30-day retention period"
          : "Permanently deleted";

    const auditEntries = deletedPrimaryRecords
      .filter((r) => r.status !== "duplicate")
      .map((rec) => ({
        jobId: rec.id,
        trackedJobId: null,
        deletedByUserId: actorUserId,
        deletedByRole: actorRoleLabel,
        deletionType,
        jobVisibility: rec.visibility || (rec.owner_user_id ? VISIBILITY.PRIVATE : VISIBILITY.GLOBAL),
        jobOwnerUserId: rec.owner_user_id ?? null,
        jobTitle: rec.title ? String(rec.title).slice(0, 255) : null,
        companyName: rec.companies?.name ? String(rec.companies.name).slice(0, 255) : null,
        reason: cleanReason,
        deletedAt: now,
      }));

    if (auditEntries.length > 0) {
      if (tx?.jobDeletionLog && typeof tx.jobDeletionLog.createMany === "function") {
        try {
          await tx.jobDeletionLog.createMany({ data: auditEntries });
        } catch (err) {
          console.warn("[jobHistory] batch deletion audit log skipped:", err?.message);
        }
      } else {
        for (const entry of auditEntries) {
          await writeDeletionAudit(tx, entry);
        }
      }
    }

    if (!isSystemCleanup) {
      for (const rec of deletedPrimaryRecords) {
        await logSystemActivity(
          {
            actorUserId,
            actorRole: actorRoleLabel,
            action: "job_permanently_deleted",
            targetType: "job",
            targetId: String(rec.id),
            summary: `${actorIsAdmin ? "Admin" : "User"} permanently deleted job "${rec.title}"`,
          },
          tx,
        );
      }
    }
  }

  return { deletedJobs: deletedCount, deletedTrackedJobs };
}

async function permanentlyDeleteJob({ jobId, actor }, db = prisma) {
  if (!actor || !actor.id) {
    throw new JobActionError(401, "Authentication required", "unauthorized");
  }
  const parsedId = parsePositiveInt(jobId);
  if (!parsedId) {
    throw new JobActionError(400, "Invalid job id", "invalid_job_id");
  }

  return runInTx(db, async (tx) => {
    if (typeof tx.$queryRawUnsafe === "function") {
      await tx.$queryRawUnsafe("SELECT id FROM jobs WHERE id = $1::bigint FOR UPDATE", BigInt(parsedId));
    }

    const existing = await tx.jobs.findUnique({
      where: { id: BigInt(parsedId) },
      include: { companies: { select: { name: true } } },
    });

    if (!existing) {
      throw new JobActionError(404, "Job not found", "job_not_found");
    }
    if (!canDeleteJob(actor, existing)) {
      throw new JobActionError(
        403,
        "You do not have permission to permanently delete this job",
        "forbidden_job_permanent_delete",
      );
    }
    if (existing.deleted_at == null) {
      throw new JobActionError(
        409,
        "Job must be soft-deleted before permanent deletion",
        "job_not_deleted",
      );
    }

    const result = await hardDeleteJobRecords(tx, [existing], {
      actor,
      reason: isAdminRole(actor.role) ? "Permanently deleted by administrator" : "Permanently deleted by owner",
      deletionType: "PERMANENT_DELETE",
      isSystemCleanup: false,
    });

    if (result.deletedJobs === 0) {
      throw new JobActionError(404, "Job not found or already deleted", "job_not_found");
    }

    return {
      id: Number(existing.id),
      title: existing.title,
      permanentlyDeleted: true,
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
  DELETION_RETENTION_DAYS,
  DELETION_RETENTION_MS,
  JobActionError,
  runInTx,
  parsePositiveInt,
  getRetentionDeadline,
  getRetentionCutoffDate,
  canDeleteJob,
  canViewJob,
  getJobHistory,
  softDeleteJob,
  bulkSoftDeleteJobs,
  restoreSoftDeletedJob,
  hardDeleteJobRecords,
  permanentlyDeleteJob,
  getDeletionAuditLogs,
  writeDeletionAudit,
};
