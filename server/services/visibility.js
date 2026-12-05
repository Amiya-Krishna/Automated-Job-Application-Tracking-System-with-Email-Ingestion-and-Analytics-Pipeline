// Single source of truth for WHO MAY SEE WHICH JOB / COMPANY / SOURCE.
//
// Core Role-Based Visibility Rule:
//   ADMIN-CREATED JOBS -> visibility = 'GLOBAL',  created_by_role = 'ADMIN', owner_user_id IS NULL.
//                         Visible to EVERY user in the system regardless of source (MANUAL, EMAIL,
//                         BROWSER_EXTENSION, or DISCOVERY).
//   USER-CREATED JOBS  -> visibility = 'PRIVATE', created_by_role = 'USER',  owner_user_id = creator's id.
//                         Visible ONLY to that specific user (and Admins for system management).
//
// Every query over `jobs` must filter with visibleJobsWhere(userId, role) (Prisma) or
// visibleJobSql(alias, placeholder, isAdmin) (raw SQL). The PostgreSQL trigger `enforce_job_scope`
// also guarantees the invariant at the database layer.

const GLOBAL_SOURCES = Object.freeze(["linkedin", "naukri", "remotive", "unstop", "indeed", "wellfound", "internshala"]);
const PRIVATE_SOURCES = Object.freeze(["manual", "gmail", "extension"]);

const VISIBILITY = Object.freeze({ GLOBAL: "GLOBAL", PRIVATE: "PRIVATE" });
const CREATOR_ROLE = Object.freeze({ ADMIN: "ADMIN", USER: "USER" });
const SOURCE_TYPES = Object.freeze({
  MANUAL: "MANUAL",
  EMAIL: "EMAIL",
  BROWSER_EXTENSION: "BROWSER_EXTENSION",
  DISCOVERY: "DISCOVERY",
});

const isPrivateSource = (name) => PRIVATE_SOURCES.includes(String(name || "").toLowerCase());
const isGlobalSource = (name) => GLOBAL_SOURCES.includes(String(name || "").toLowerCase());
const isAdminRole = (role) => String(role || "").toLowerCase() === "admin";

/**
 * Prisma `where` fragment for reading `jobs`:
 *  - ADMIN: sees all jobs across the system (empty filter).
 *  - USER:  sees all GLOBAL jobs + only their OWN PRIVATE jobs.
 */
function visibleJobsWhere(userId, role = "user") {
  if (isAdminRole(role)) return { deleted_at: null };
  const id = Number(userId);
  if (!Number.isInteger(id) || id < 1) throw new Error("visibleJobsWhere: a valid user id is required");
  return {
    AND: [
      { deleted_at: null },
      {
        OR: [
          { visibility: VISIBILITY.GLOBAL, owner_user_id: null },
          { owner_user_id: id },
        ],
      },
    ],
  };
}

/**
 * Strict visibility filter for user-facing job lists (guarantees private jobs of other users
 * are NEVER included, even if legacy rows had null visibility before migration).
 * Note: In PostgreSQL the trigger ensures `owner_user_id IS NULL` iff `visibility = 'GLOBAL'`.
 */
function visibleUserJobsWhere(userId) {
  const id = Number(userId);
  if (!Number.isInteger(id) || id < 1) throw new Error("visibleUserJobsWhere: a valid user id is required");
  return {
    AND: [
      { deleted_at: null },
      {
        OR: [
          { visibility: VISIBILITY.GLOBAL, owner_user_id: null },
          { owner_user_id: id },
        ],
      },
    ],
  };
}

/** Prisma `where` fragment: only global (admin-created) active jobs. */
const globalJobsWhere = () => ({ owner_user_id: null, visibility: VISIBILITY.GLOBAL, deleted_at: null });

/** Raw SQL fragment (alias `j`), parameter placeholder supplied by the caller: `$n`. */
const visibleJobSql = (alias, placeholder, isAdmin = false) =>
  isAdmin
    ? `(${alias}.deleted_at IS NULL)`
    : `(${alias}.deleted_at IS NULL AND ((${alias}.visibility = 'GLOBAL' AND ${alias}.owner_user_id IS NULL) OR ${alias}.owner_user_id = ${placeholder}))`;

/**
 * Maps whatever a client sent as "source" to the canonical origin + sourceType + platform.
 * Visibility is NOT decided here — it is decided by resolveJobOwnership() from the
 * authenticated user's database role!
 */
function normalizeOrigin(sourceName, platform) {
  const s = String(sourceName || "").trim().toLowerCase();
  const p = String(platform || "").trim().toLowerCase().slice(0, 50) || null;
  if (s === "gmail" || s === "email") {
    return { origin: "gmail", sourceType: SOURCE_TYPES.EMAIL, platform: null };
  }
  if (s === "manual" || s === "") {
    return { origin: "manual", sourceType: SOURCE_TYPES.MANUAL, platform: null };
  }
  if (s === "extension" || s === "browser_extension") {
    return { origin: "extension", sourceType: SOURCE_TYPES.BROWSER_EXTENSION, platform: p && isGlobalSource(p) ? p : p };
  }
  if (isGlobalSource(s)) {
    return { origin: "extension", sourceType: SOURCE_TYPES.BROWSER_EXTENSION, platform: s };
  }
  return { origin: "manual", sourceType: SOURCE_TYPES.MANUAL, platform: null };
}

/**
 * Resolves authoritative ownership & visibility fields from the authenticated creator's
 * database role (never from request payload fields).
 */
function resolveJobOwnership({ userId, role, sourceName, platform, isDiscovery = false }) {
  const admin = isAdminRole(role);
  const uid = userId != null ? Number(userId) : null;

  if (isDiscovery) {
    const board = String(sourceName || "").trim().toLowerCase();
    return {
      createdByUserId: Number.isInteger(uid) && uid > 0 ? uid : null,
      createdByRole: CREATOR_ROLE.ADMIN,
      visibility: VISIBILITY.GLOBAL,
      ownerUserId: null,
      sourceName: board,
      sourceType: SOURCE_TYPES.DISCOVERY,
      platform: board || null,
    };
  }

  if (!Number.isInteger(uid) || uid < 1) {
    throw new Error("resolveJobOwnership: authenticated userId is required");
  }

  const { origin, sourceType, platform: resolvedPlatform } = normalizeOrigin(sourceName, platform);
  const createdByRole = admin ? CREATOR_ROLE.ADMIN : CREATOR_ROLE.USER;
  const visibility = admin ? VISIBILITY.GLOBAL : VISIBILITY.PRIVATE;
  const ownerUserId = admin ? null : uid;

  return {
    createdByUserId: uid,
    createdByRole,
    visibility,
    ownerUserId,
    sourceName: origin,
    sourceType,
    platform: resolvedPlatform,
  };
}

module.exports = {
  GLOBAL_SOURCES,
  PRIVATE_SOURCES,
  VISIBILITY,
  CREATOR_ROLE,
  SOURCE_TYPES,
  isPrivateSource,
  isGlobalSource,
  isAdminRole,
  visibleJobsWhere,
  visibleUserJobsWhere,
  globalJobsWhere,
  visibleJobSql,
  normalizeOrigin,
  resolveJobOwnership,
};
