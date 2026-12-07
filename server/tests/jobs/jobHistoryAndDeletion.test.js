const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const express = require("express");

process.env.JWT_SECRET = "test-job-history-secret";
if (!BigInt.prototype.toJSON) {
  // Match server/lib/prisma.js BigInt serialization behavior in Express JSON responses.
  BigInt.prototype.toJSON = function toJSON() {
    return Number(this);
  };
}

require("../helpers/prismaClientFallback");
try {
  const prismaClientId = require.resolve(path.join(__dirname, "..", "..", "generated", "prisma", "client"));
  require.cache[prismaClientId] = require.cache[prismaClientId] || {
    id: prismaClientId,
    filename: prismaClientId,
    loaded: true,
    exports: { Prisma: { PrismaClientKnownRequestError: class extends Error {} }, PrismaClient: class { async $disconnect() {} } },
  };
} catch {}

function matchesCondition(row, where) {
  if (!where || typeof where !== "object") return true;
  if (Array.isArray(where.AND)) {
    if (!where.AND.every((sub) => matchesCondition(row, sub))) return false;
  }
  if (Array.isArray(where.OR)) {
    if (!where.OR.some((sub) => matchesCondition(row, sub))) return false;
  }

  for (const [k, v] of Object.entries(where)) {
    if (k === "AND" || k === "OR") continue;
    if (v === undefined) continue;
    const val = row[k];

    if (v === null) {
      if (val !== null && val !== undefined) return false;
      continue;
    }
    if (typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) {
        const list = (v.in || []).map((x) => (typeof x === "bigint" ? Number(x) : x));
        const norm = typeof val === "bigint" ? Number(val) : val;
        if (!list.includes(norm)) return false;
      }
      if ("notIn" in v) {
        const list = (v.notIn || []).map((x) => (typeof x === "bigint" ? Number(x) : x));
        const norm = typeof val === "bigint" ? Number(val) : val;
        if (list.includes(norm)) return false;
      }
      if ("not" in v) {
        const rhs = typeof v.not === "bigint" ? Number(v.not) : v.not;
        const lhs = typeof val === "bigint" ? Number(val) : val;
        if (rhs === null) {
          if (lhs == null) return false;
        } else if (lhs === rhs) {
          return false;
        }
      }
      if ("contains" in v) {
        if (!String(val || "").toLowerCase().includes(String(v.contains).toLowerCase())) {
          return false;
        }
      }
      if ("gte" in v) {
        if (val == null || new Date(val).getTime() < new Date(v.gte).getTime()) return false;
      }
      if ("lte" in v) {
        if (val == null || new Date(val).getTime() > new Date(v.lte).getTime()) return false;
      }
      // Relation filters like `companies: { name: ... }` or `match_scores: { some: ... }` are skipped in unit mock when already scoped.
      continue;
    }

    const lhs = typeof val === "bigint" ? Number(val) : val;
    const rhs = typeof v === "bigint" ? Number(v) : v;
    if (lhs !== rhs) return false;
  }
  return true;
}

function createStatefulDb() {
  let seq = {
    user: 10,
    company: 100,
    source: 200,
    job: 1000,
    tracked: 2000,
    app: 3000,
    delLog: 4000,
    activity: 5000,
    profile: 6000,
    score: 7000,
  };

  const T = {
    users: [],
    companies: [],
    sources: [],
    jobs: [],
    trackedJobs: [],
    applications: [],
    jobDeletionLogs: [],
    systemActivities: [],
    userProfiles: [],
    matchScores: [],
    savedJobs: [],
    jobNotes: [],
    jobReminders: [],
  };

  const enrichJob = (j) => {
    const comp = T.companies.find((c) => Number(c.id) === Number(j.company_id)) || null;
    const src = T.sources.find((s) => Number(s.id) === Number(j.source_id)) || null;
    const owner = j.owner_user_id != null ? T.users.find((u) => u.id === Number(j.owner_user_id)) || null : null;
    const createdBy = j.created_by_user_id != null ? T.users.find((u) => u.id === Number(j.created_by_user_id)) || null : null;
    return {
      ...j,
      companies: comp ? { id: comp.id, name: comp.name } : null,
      job_sources: src ? { id: src.id, name: src.name, scope: src.scope } : null,
      owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null,
      createdBy: createdBy ? { id: createdBy.id, name: createdBy.name, email: createdBy.email, role: createdBy.role } : null,
      match_scores: T.matchScores.filter((m) => Number(m.job_id) === Number(j.id)),
      savedJobs: [],
    };
  };

  const add = {
    user({ name, email, role = "user", status = "ACTIVE" }) {
      const id = ++seq.user;
      const u = { id, name, email, role, status, tokenVersion: 0, createdAt: new Date() };
      T.users.push(u);
      return u;
    },
    company(name) {
      const id = BigInt(++seq.company);
      const c = { id, name, normalized_name: name.toLowerCase(), domain: `${name.toLowerCase()}.com` };
      T.companies.push(c);
      return c;
    },
    source(name = "linkedin", scope = "global") {
      const id = ++seq.source;
      const s = { id, name, base_url: `https://${name}.com`, scope, owner_user_id: null };
      T.sources.push(s);
      return s;
    },
    job({
      title,
      company,
      visibility = "GLOBAL",
      created_by_role = "ADMIN",
      owner_user_id = null,
      created_by_user_id = null,
      source_type = "DISCOVERY",
      created_at = new Date(),
      posted_at = null,
      deleted_at = null,
      external_job_id = null,
      source_id = null,
    }) {
      const comp = typeof company === "string" ? T.companies.find((c) => c.name === company) || add.company(company) : company;
      const id = BigInt(++seq.job);
      const row = {
        id,
        company_id: comp.id,
        title,
        normalized_title: title.toLowerCase(),
        description: `${title} role description`,
        location: "Remote",
        remote_type: "remote",
        experience_level: "senior",
        job_type: "full-time",
        salary_text: null,
        skills: ["Node.js", "PostgreSQL"],
        visibility,
        created_by_role,
        owner_user_id,
        created_by_user_id,
        source_type,
        source_id,
        source_url: `https://example.com/jobs/${id}`,
        external_job_id,
        canonical_job_id: id,
        platform: "linkedin",
        status: "new",
        posted_at,
        scraped_at: created_at,
        created_at,
        deleted_at,
        deleted_by: null,
        deletion_reason: null,
      };
      T.jobs.push(row);
      return row;
    },
    tracked({ userId, company, role, status = "Applied", engineJobId = null, applicationDate = new Date(), deletedAt = null }) {
      const id = ++seq.tracked;
      const row = {
        id,
        userId,
        company,
        role,
        status,
        engineJobId: engineJobId != null ? BigInt(engineJobId) : null,
        applicationDate,
        interviewDate: null,
        deadline: null,
        notes: "",
        sourceType: "MANUAL",
        jobUrl: null,
        createdAt: applicationDate,
        updatedAt: applicationDate,
        deletedAt,
        deletedBy: null,
        deletionReason: null,
      };
      T.trackedJobs.push(row);
      return row;
    },
    application({ jobId, status = "queued" }) {
      const id = BigInt(++seq.app);
      const row = { id, job_id: BigInt(jobId), status, applied_at: new Date(), updated_at: new Date() };
      T.applications.push(row);
      return row;
    },
    profileAndMatch({ userId, jobId, score = 85 }) {
      let profile = T.userProfiles.find((p) => p.user_id === userId);
      if (!profile) {
        profile = { id: ++seq.profile, user_id: userId };
        T.userProfiles.push(profile);
      }
      const m = { id: BigInt(++seq.score), job_id: BigInt(jobId), profile_id: profile.id, score, method: "tfidf", explanation: {} };
      T.matchScores.push(m);
      return m;
    },
  };

  const prisma = {
    async $transaction(fn) {
      return fn(prisma);
    },
    user: {
      async findUnique({ where }) {
        if (where.id != null) return T.users.find((u) => u.id === Number(where.id)) || null;
        if (where.email) return T.users.find((u) => u.email === where.email) || null;
        return null;
      },
      async findMany({ where } = {}) {
        return T.users.filter((u) => matchesCondition(u, where));
      },
      async count({ where } = {}) {
        return T.users.filter((u) => matchesCondition(u, where)).length;
      },
    },
    userSession: {
      async findUnique() {
        return null;
      },
    },
    companies: {
      async count({ where } = {}) {
        return T.companies.filter((c) => matchesCondition(c, where)).length;
      },
      async findMany({ where } = {}) {
        return T.companies.filter((c) => matchesCondition(c, where));
      },
    },
    job_sources: {
      async count({ where } = {}) {
        return T.sources.filter((s) => matchesCondition(s, where)).length;
      },
    },
    scrapeRun: {
      async count() {
        return 0;
      },
    },
    user_profile: {
      async findUnique({ where }) {
        return T.userProfiles.find((p) => p.user_id === where.user_id) || null;
      },
    },
    savedJob: {
      async findMany() {
        return [];
      },
    },
    jobNote: {
      async findMany() {
        return [];
      },
    },
    jobReminder: {
      async findMany() {
        return [];
      },
    },
    applications: {
      async count({ where } = {}) {
        return T.applications.filter((a) => matchesCondition(a, where)).length;
      },
    },
    jobs: {
      async findUnique({ where }) {
        const found = T.jobs.find((j) => Number(j.id) === Number(where.id));
        return found ? enrichJob(found) : null;
      },
      async findFirst({ where } = {}) {
        const found = T.jobs.find((j) => matchesCondition(j, where));
        return found ? enrichJob(found) : null;
      },
      async findMany({ where, skip = 0, take, orderBy } = {}) {
        let rows = T.jobs.filter((j) => matchesCondition(j, where)).map(enrichJob);
        if (orderBy) {
          rows = rows.sort((a, b) => Number(b.id) - Number(a.id));
        }
        return take != null ? rows.slice(skip, skip + take) : rows.slice(skip);
      },
      async count({ where } = {}) {
        return T.jobs.filter((j) => matchesCondition(j, where)).length;
      },
      async update({ where, data }) {
        const idx = T.jobs.findIndex((j) => Number(j.id) === Number(where.id));
        if (idx < 0) throw new Error("Not found");
        Object.assign(T.jobs[idx], data);
        return enrichJob(T.jobs[idx]);
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (let i = 0; i < T.jobs.length; i += 1) {
          if (matchesCondition(T.jobs[i], where)) {
            Object.assign(T.jobs[i], data);
            count += 1;
          }
        }
        return { count };
      },
      async deleteMany({ where } = {}) {
        const removed = [];
        T.jobs = T.jobs.filter((j) => {
          if (matchesCondition(j, where)) {
            removed.push(j.id);
            return false;
          }
          return true;
        });
        if (removed.length) {
          const removedSet = new Set(removed.map((id) => String(id)));
          T.applications = T.applications.filter((a) => !removedSet.has(String(a.job_id)));
          T.matchScores = T.matchScores.filter((m) => !removedSet.has(String(m.job_id)));
        }
        return { count: removed.length };
      },
    },
    trackedJob: {
      async findFirst({ where } = {}) {
        return T.trackedJobs.find((t) => matchesCondition(t, where)) || null;
      },
      async findUnique({ where }) {
        return T.trackedJobs.find((t) => t.id === Number(where.id)) || null;
      },
      async findMany({ where } = {}) {
        return T.trackedJobs.filter((t) => matchesCondition(t, where));
      },
      async update({ where, data }) {
        const idx = T.trackedJobs.findIndex((t) => t.id === Number(where.id));
        if (idx < 0) throw new Error("Not found");
        Object.assign(T.trackedJobs[idx], data);
        return T.trackedJobs[idx];
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (let i = 0; i < T.trackedJobs.length; i += 1) {
          if (matchesCondition(T.trackedJobs[i], where)) {
            Object.assign(T.trackedJobs[i], data);
            count += 1;
          }
        }
        return { count };
      },
      async deleteMany({ where } = {}) {
        const before = T.trackedJobs.length;
        T.trackedJobs = T.trackedJobs.filter((t) => !matchesCondition(t, where));
        return { count: before - T.trackedJobs.length };
      },
    },
    jobDeletionLog: {
      async create({ data }) {
        const row = { id: ++seq.delLog, ...data, createdAt: new Date() };
        T.jobDeletionLogs.push(row);
        return row;
      },
      async count() {
        return T.jobDeletionLogs.length;
      },
      async findMany({ skip = 0, take = 25 } = {}) {
        const sorted = [...T.jobDeletionLogs].sort(
          (a, b) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime() || b.id - a.id,
        );
        return sorted.slice(skip, skip + take).map((r) => ({
          ...r,
          deletedBy: T.users.find((u) => u.id === r.deletedByUserId) || null,
        }));
      },
    },
    systemActivity: {
      async create({ data }) {
        const row = { id: ++seq.activity, ...data, createdAt: new Date() };
        T.systemActivities.push(row);
        return row;
      },
      async findMany() {
        return T.systemActivities;
      },
    },
    async query(sql, params = []) {
      const normalized = String(sql).replace(/\s+/g, " ");
      const userId = Number(params[0]);
      if (normalized.includes("FROM tracked_jobs") && normalized.includes("total_applications")) {
        const active = T.trackedJobs.filter((t) => t.userId === userId && t.deletedAt == null);
        const interviews = active.filter((t) => ["Interview", "Interview Scheduled"].includes(t.status)).length;
        const offers = active.filter((t) => ["Offer", "Offer Received"].includes(t.status)).length;
        const responses = active.filter((t) => ["Interview", "Interview Scheduled", "Assessment", "Offer", "Offer Received", "Rejected"].includes(t.status)).length;
        return {
          rows: [
            {
              total_applications: active.length,
              responses,
              interviews,
              offers,
              response_rate_pct: active.length ? Math.round((responses / active.length) * 1000) / 10 : null,
              applied_to_interview_pct: active.length ? Math.round((interviews / active.length) * 1000) / 10 : null,
              interview_to_offer_pct: interviews ? Math.round((offers / interviews) * 1000) / 10 : null,
              applied_to_offer_pct: active.length ? Math.round((offers / active.length) * 1000) / 10 : null,
            },
          ],
        };
      }
      if (normalized.includes("WITH matched AS")) {
        const profileIds = new Set(T.userProfiles.filter((p) => p.user_id === userId).map((p) => p.id));
        const activeJobIds = new Set(T.jobs.filter((j) => j.deleted_at == null).map((j) => String(j.id)));
        const matchedIds = new Set(
          T.matchScores
            .filter((m) => profileIds.has(m.profile_id) && m.score >= 70 && activeJobIds.has(String(m.job_id)))
            .map((m) => String(m.job_id)),
        );
        const activeTracked = T.trackedJobs.filter((t) => t.userId === userId && t.deletedAt == null);
        return {
          rows: [
            {
              matched: matchedIds.size,
              applied: activeTracked.length,
              interview: activeTracked.filter((t) => ["Interview", "Interview Scheduled"].includes(t.status)).length,
              offer: activeTracked.filter((t) => ["Offer", "Offer Received"].includes(t.status)).length,
            },
          ],
        };
      }
      return { rows: [] };
    },
  };

  return { T, add, prisma };
}

const { T, add, prisma } = createStatefulDb();
prisma.query = prisma.query.bind(prisma);

const prismaLibId = require.resolve("../../lib/prisma");
require.cache[prismaLibId] = {
  id: prismaLibId,
  filename: prismaLibId,
  loaded: true,
  exports: Object.assign(prisma, { query: prisma.query }),
};

const auth = require("../../middleware/authMiddleware");
const requireAdmin = require("../../middleware/requireAdmin");
const jobRoutes = require("../../routes/jobRoutes");
const adminRoutes = require("../../routes/adminRoutes");
const engineJobsRoutes = require("../../routes/engineJobsRoutes");
const analyticsRoutes = require("../../routes/analyticsRoutes");
const { getJobHistory, canDeleteJob } = require("../../services/jobHistoryService");

const app = express();
app.use(express.json());
app.use("/api/jobs", auth, jobRoutes);
app.use("/api/admin", auth, requireAdmin, adminRoutes);
app.use("/api/engine/jobs", auth, engineJobsRoutes);
app.use("/api/analytics", auth, analyticsRoutes);

let server;
let base;
test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const tokenFor = (user) => jwt.sign({ id: user.id, role: user.role, tv: 0 }, process.env.JWT_SECRET, { expiresIn: "1h" });

async function apiCall(method, urlPath, { token, body } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { token } : {}),
    },
    body: body !== undefined && method !== "GET" ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, body: json };
}

// Seed deterministic multi-year / multi-owner fixtures
const admin = add.user({ name: "Admin Root", email: "admin@tracktrail.dev", role: "admin" });
const alice = add.user({ name: "Alice Candidate", email: "alice@tracktrail.dev", role: "user" });
const bob = add.user({ name: "Bob Candidate", email: "bob@tracktrail.dev", role: "user" });

const adminTok = tokenFor(admin);
const aliceTok = tokenFor(alice);
const bobTok = tokenFor(bob);

// Jobs created across 2025 & 2026 (note posted_at intentionally differs from created_at to prove created_at drives grouping)
const jobAdminGlobal2026Dec = add.job({
  title: "Staff Platform Engineer",
  company: "Google",
  visibility: "GLOBAL",
  created_by_role: "ADMIN",
  owner_user_id: null,
  created_by_user_id: admin.id,
  source_type: "DISCOVERY",
  created_at: new Date("2026-12-03T10:00:00Z"),
  posted_at: new Date("2024-01-01T00:00:00Z"),
});

const jobAdminGlobal2025Mar = add.job({
  title: "Principal SRE",
  company: "Cloudflare",
  visibility: "GLOBAL",
  created_by_role: "ADMIN",
  owner_user_id: null,
  created_by_user_id: admin.id,
  source_type: "DISCOVERY",
  created_at: new Date("2025-03-14T10:00:00Z"),
});

const jobAlicePrivate2026Nov = add.job({
  title: "Backend Node Developer",
  company: "Stripe",
  visibility: "PRIVATE",
  created_by_role: "USER",
  owner_user_id: alice.id,
  created_by_user_id: alice.id,
  source_type: "MANUAL",
  created_at: new Date("2026-11-18T12:00:00Z"),
});

const jobAlicePrivate2026Dec = add.job({
  title: "Senior API Engineer",
  company: "Google",
  visibility: "PRIVATE",
  created_by_role: "USER",
  owner_user_id: alice.id,
  created_by_user_id: alice.id,
  source_type: "EMAIL",
  created_at: new Date("2026-12-04T09:30:00Z"),
});

const jobAliceGlobalByUser = add.job({
  title: "Open Source Contributor Fellowship",
  company: "Linux Foundation",
  visibility: "GLOBAL",
  created_by_role: "USER",
  owner_user_id: null,
  created_by_user_id: alice.id,
  source_type: "MANUAL",
  created_at: new Date("2026-10-02T08:00:00Z"),
});

const jobBobPrivate2026Dec = add.job({
  title: "Secret Staff ML Engineer",
  company: "OpenAI",
  visibility: "PRIVATE",
  created_by_role: "USER",
  owner_user_id: bob.id,
  created_by_user_id: bob.id,
  source_type: "BROWSER_EXTENSION",
  created_at: new Date("2026-12-01T15:00:00Z"),
});

const jobInFlight = add.job({
  title: "Queued Bot Application Role",
  company: "Vercel",
  visibility: "GLOBAL",
  created_by_role: "ADMIN",
  owner_user_id: null,
  created_by_user_id: admin.id,
  source_type: "DISCOVERY",
  created_at: new Date("2026-09-10T10:00:00Z"),
});
add.application({ jobId: jobInFlight.id, status: "running" });

// Linked tracked job & analytics match score for Alice's private Dec 2026 job
const aliceTrackedLinked = add.tracked({
  userId: alice.id,
  company: "Google",
  role: "Senior API Engineer",
  status: "Applied",
  engineJobId: jobAlicePrivate2026Dec.id,
  applicationDate: new Date("2026-12-04T09:30:00Z"),
});
add.profileAndMatch({ userId: alice.id, jobId: jobAlicePrivate2026Dec.id, score: 92 });
add.profileAndMatch({ userId: alice.id, jobId: jobAdminGlobal2026Dec.id, score: 88 });

const bobTrackedPrivate = add.tracked({
  userId: bob.id,
  company: "OpenAI",
  role: "Secret Staff ML Engineer",
  status: "Interview",
  engineJobId: jobBobPrivate2026Dec.id,
});

test("1. Unauthenticated requests return 401 across history, deletion, recovery, and audit routes", async () => {
  const routes = [
    ["GET", "/api/jobs/history"],
    ["GET", "/api/jobs/history/stats"],
    ["DELETE", `/api/jobs/history/${jobAlicePrivate2026Nov.id}`],
    ["POST", "/api/jobs/history/bulk-delete"],
    ["POST", `/api/jobs/history/${jobAlicePrivate2026Nov.id}/restore`],
    ["DELETE", `/api/jobs/history/${jobAlicePrivate2026Nov.id}/permanent`],
    ["DELETE", `/api/jobs/${aliceTrackedLinked.id}`],
    ["GET", "/api/admin/audit-logs/deletions"],
  ];

  for (const [method, p] of routes) {
    const r = await apiCall(method, p, method === "POST" ? { body: { ids: [1] } } : {});
    assert.equal(r.status, 401, `Expected 401 for unauthenticated ${method} ${p}`);
  }
});

test("2. Chronological Year/Month grouping uses created_at (newest first), accurate counts, search, filters, sort & pagination", async () => {
  // Admin view sees all 7 jobs (including Bob's private job), newest year & newest month first
  const res = await apiCall("GET", "/api/jobs/history", { token: adminTok });
  assert.equal(res.status, 200);
  assert.equal(res.body.meta.total, 7);
  assert.equal(res.body.grouped[0].year, 2026);
  assert.equal(res.body.grouped[0].totalCount, 6);
  assert.equal(res.body.grouped[0].months[0].month, 12);
  assert.equal(res.body.grouped[0].months[0].monthName, "December");
  assert.equal(res.body.grouped[0].months[0].totalCount, 3);
  assert.equal(res.body.grouped[1].year, 2025);
  assert.equal(res.body.grouped[1].months[0].month, 3);

  // Specifically verify jobAdminGlobal2026Dec (posted_at=2024, created_at=2026-12) is categorized under 2026-12
  const dec2026Ids = res.body.grouped[0].months[0].jobs.map((j) => j.id);
  assert.ok(dec2026Ids.includes(Number(jobAdminGlobal2026Dec.id)));

  // Search by company "google"
  const googleRes = await apiCall("GET", "/api/jobs/history?search=google", { token: adminTok });
  assert.equal(googleRes.status, 200);
  assert.equal(googleRes.body.meta.total, 2);

  // Filter by year + month + visibility + sourceType
  const filtered = await apiCall("GET", "/api/jobs/history?year=2026&month=12&visibility=PRIVATE&sourceType=EMAIL", {
    token: aliceTok,
  });
  assert.equal(filtered.status, 200);
  assert.equal(filtered.body.meta.total, 1);
  assert.equal(filtered.body.data[0].id, Number(jobAlicePrivate2026Dec.id));

  // Alice never sees Bob's private job in /api/jobs/history even with ownerId param spoofing!
  const aliceScoped = await apiCall("GET", `/api/jobs/history?ownerId=${bob.id}`, { token: aliceTok });
  assert.equal(aliceScoped.status, 200);
  assert.equal(
    aliceScoped.body.data.some((j) => j.id === Number(jobBobPrivate2026Dec.id)),
    false,
    "User must never access another user's private jobs via ownerId query spoofing",
  );

  // Admin filtering by Bob's ownerId sees Bob's job
  const adminBobFilter = await apiCall("GET", `/api/jobs/history?ownerId=${bob.id}`, { token: adminTok });
  assert.equal(adminBobFilter.status, 200);
  assert.equal(adminBobFilter.body.meta.total, 1);
  assert.equal(adminBobFilter.body.data[0].id, Number(jobBobPrivate2026Dec.id));

  // Sort oldest first
  const oldestRes = await apiCall("GET", "/api/jobs/history?sort=oldest", { token: adminTok });
  assert.equal(oldestRes.status, 200);
  assert.equal(oldestRes.body.grouped[0].year, 2025);

  // Pagination check
  const page2 = await apiCall("GET", "/api/jobs/history?page=2&pageSize=2", { token: adminTok });
  assert.equal(page2.status, 200);
  assert.equal(page2.body.data.length, 2);
  assert.equal(page2.body.meta.totalPages, 4);
});

test("3. Strict RBAC & IDOR protection: Users cannot delete Admin global jobs or other users' jobs", async () => {
  // Alice cannot delete Admin Global job even when spoofing body userId/role
  const spoofAdminDel = await apiCall("DELETE", `/api/jobs/history/${jobAdminGlobal2026Dec.id}`, {
    token: aliceTok,
    body: { userId: admin.id, role: "admin" },
  });
  assert.equal(spoofAdminDel.status, 403);
  assert.equal(spoofAdminDel.body.code, "forbidden_job_delete");
  assert.equal(jobAdminGlobal2026Dec.deleted_at, null);

  // Alice cannot delete Bob's private job (IDOR attempt)
  const idorBobDel = await apiCall("DELETE", `/api/jobs/history/${jobBobPrivate2026Dec.id}`, {
    token: aliceTok,
    body: { userId: bob.id, ownerUserId: bob.id },
  });
  assert.equal(idorBobDel.status, 403);
  assert.equal(jobBobPrivate2026Dec.deleted_at, null);

  // Alice cannot delete Bob's TrackedJob via DELETE /api/jobs/:id
  const bobTrackedDel = await apiCall("DELETE", `/api/jobs/${bobTrackedPrivate.id}`, {
    token: aliceTok,
  });
  assert.equal(bobTrackedDel.status, 403);
  assert.equal(bobTrackedPrivate.deletedAt, null);

  // Bob cannot delete Alice's user-created Global job either
  const bobDelAliceGlobal = await apiCall("DELETE", `/api/jobs/history/${jobAliceGlobalByUser.id}`, {
    token: bobTok,
  });
  assert.equal(bobDelAliceGlobal.status, 403);
  assert.equal(canDeleteJob({ id: bob.id, role: "user" }, jobAliceGlobalByUser), false);

  // Invalid IDs return 400, nonexistent ID returns 404
  assert.equal((await apiCall("DELETE", "/api/jobs/history/not-an-id", { token: adminTok })).status, 400);
  assert.equal((await apiCall("DELETE", "/api/jobs/history/0", { token: adminTok })).status, 400);
  assert.equal((await apiCall("DELETE", "/api/jobs/history/9999999", { token: adminTok })).status, 404);

  // In-flight automated application prevents deletion with 409
  const conflict = await apiCall("DELETE", `/api/jobs/history/${jobInFlight.id}`, { token: adminTok });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, "application_in_flight");
});

test("4. User can delete own Private & own User-created Global job; soft delete updates listings, analytics & prevents duplicate deletion", async () => {
  // Check baseline analytics before Alice deletes her private job linked to trackedJob + matchScore
  const analyticsBefore = await apiCall("GET", "/api/analytics?range=30", { token: aliceTok });
  assert.equal(analyticsBefore.status, 200);
  assert.equal(analyticsBefore.body.data.totalApplications, 1);

  const funnelBefore = await apiCall("GET", "/api/analytics/funnel", { token: aliceTok });
  assert.equal(funnelBefore.status, 200);
  assert.equal(funnelBefore.body.data.matched, 2);
  assert.equal(funnelBefore.body.data.applied, 1);

  // Alice deletes her own private job
  const delOwnPrivate = await apiCall("DELETE", `/api/jobs/history/${jobAlicePrivate2026Dec.id}`, {
    token: aliceTok,
    body: { reason: "Position filled" },
  });
  assert.equal(delOwnPrivate.status, 200);
  assert.equal(delOwnPrivate.body.data.softDeleted, true);
  assert.ok(jobAlicePrivate2026Dec.deleted_at != null);
  assert.equal(jobAlicePrivate2026Dec.deleted_by, alice.id);
  // Linked TrackedJob should also be soft deleted cleanly
  assert.ok(aliceTrackedLinked.deletedAt != null);

  // Duplicate delete must return 404 safely without inserting a duplicate deletion log
  const logCountBeforeDup = T.jobDeletionLogs.length;
  const dupDel = await apiCall("DELETE", `/api/jobs/history/${jobAlicePrivate2026Dec.id}`, { token: aliceTok });
  assert.equal(dupDel.status, 404);
  assert.equal(T.jobDeletionLogs.length, logCountBeforeDup);

  // Soft-deleted job disappears from History, Engine Jobs, Analytics & Funnel
  const histAfter = await apiCall("GET", "/api/jobs/history", { token: aliceTok });
  assert.equal(
    histAfter.body.data.some((j) => j.id === Number(jobAlicePrivate2026Dec.id)),
    false,
  );
  const engineAfter = await apiCall("GET", "/api/engine/jobs", { token: aliceTok });
  assert.equal(
    engineAfter.body.data.some((j) => Number(j.id) === Number(jobAlicePrivate2026Dec.id)),
    false,
  );

  const analyticsAfter = await apiCall("GET", "/api/analytics?range=30", { token: aliceTok });
  assert.equal(analyticsAfter.body.data.totalApplications, 0);
  const funnelAfter = await apiCall("GET", "/api/analytics/funnel", { token: aliceTok });
  assert.equal(funnelAfter.body.data.matched, 1);
  assert.equal(funnelAfter.body.data.applied, 0);

  // Alice CAN delete her own user-created GLOBAL job
  assert.equal(canDeleteJob({ id: alice.id, role: "user" }, jobAliceGlobalByUser), true);
  const delOwnGlobal = await apiCall("DELETE", `/api/jobs/history/${jobAliceGlobalByUser.id}`, {
    token: aliceTok,
  });
  assert.equal(delOwnGlobal.status, 200);

  // Alice CAN soft-delete her own standalone TrackedJob via DELETE /api/jobs/:id; duplicate delete -> 404
  const aliceStandaloneTracked = add.tracked({
    userId: alice.id,
    company: "Acme Corp",
    role: "Product Engineer",
    status: "Interested",
  });
  const delTrackedOwn = await apiCall("DELETE", `/api/jobs/${aliceStandaloneTracked.id}`, {
    token: aliceTok,
  });
  assert.equal(delTrackedOwn.status, 200);
  assert.ok(aliceStandaloneTracked.deletedAt != null);
  const delTrackedDup = await apiCall("DELETE", `/api/jobs/${aliceStandaloneTracked.id}`, {
    token: aliceTok,
  });
  assert.equal(delTrackedDup.status, 404);
});

test("5. Admin and User can view scoped Deleted Jobs, restore authorized deleted jobs, permanently delete, and inspect audit logs", async () => {
  // Normal user is still denied Admin deletion audit logs
  assert.equal((await apiCall("GET", "/api/admin/audit-logs/deletions", { token: aliceTok })).status, 403);

  // Admin soft-deletes Admin Global job (2025-03) and moderates Bob's Private job (2026-12)
  const delAdminGlobal = await apiCall("DELETE", `/api/jobs/history/${jobAdminGlobal2025Mar.id}`, {
    token: adminTok,
    body: { reason: "Stale listing cleanup" },
  });
  assert.equal(delAdminGlobal.status, 200);

  const delBobByAdmin = await apiCall("DELETE", `/api/jobs/history/${jobBobPrivate2026Dec.id}`, {
    token: adminTok,
    body: { reason: "Policy moderation" },
  });
  assert.equal(delBobByAdmin.status, 200);

  // Alice CANNOT soft-delete, restore, or permanently delete Admin's global job or Bob's private job;
  // soft-deleting an already soft-deleted record still returns 404 (already_deleted) before 403.
  const delAlreadyDeletedByNonOwner = await apiCall("DELETE", `/api/jobs/history/${jobBobPrivate2026Dec.id}`, { token: aliceTok });
  assert.equal(delAlreadyDeletedByNonOwner.status, 404);
  assert.equal(delAlreadyDeletedByNonOwner.body.code, "already_deleted");
  assert.equal((await apiCall("POST", `/api/jobs/history/${jobAdminGlobal2025Mar.id}/restore`, { token: aliceTok })).status, 403);
  assert.equal((await apiCall("POST", `/api/jobs/history/${jobBobPrivate2026Dec.id}/restore`, { token: aliceTok })).status, 403);
  assert.equal((await apiCall("DELETE", `/api/jobs/history/${jobAdminGlobal2025Mar.id}/permanent`, { token: aliceTok })).status, 403);
  assert.equal((await apiCall("DELETE", `/api/jobs/history/${jobBobPrivate2026Dec.id}/permanent`, { token: aliceTok })).status, 403);

  // Deleted job disappears from Admin catalog list as well
  const adminList = await apiCall("GET", "/api/admin/jobs", { token: adminTok });
  assert.equal(adminList.status, 200);
  assert.equal(
    adminList.body.data.some((j) => Number(j.id) === Number(jobAdminGlobal2025Mar.id)),
    false,
  );

  // Admin views deleted archive & audit logs
  const deletedArchive = await apiCall("GET", "/api/jobs/history?onlyDeleted=true", { token: adminTok });
  assert.equal(deletedArchive.status, 200);
  assert.ok(deletedArchive.body.data.some((j) => j.id === Number(jobAdminGlobal2025Mar.id)));
  assert.ok(deletedArchive.body.data.every((j) => j.canRestore === true && j.canPermanentDelete === true));

  // Normal user passing onlyDeleted=true sees ONLY their own deleted jobs (never Admin global or Bob's private jobs)
  const userDeletedTry = await apiCall("GET", "/api/jobs/history?onlyDeleted=true", { token: aliceTok });
  assert.equal(userDeletedTry.status, 200);
  assert.ok(userDeletedTry.body.data.some((j) => j.id === Number(jobAlicePrivate2026Dec.id)));
  assert.equal(userDeletedTry.body.data.every((j) => j.isOwner === true && j.canRestore === true && j.canPermanentDelete === true), true);
  assert.equal(userDeletedTry.body.data.some((j) => j.id === Number(jobAdminGlobal2025Mar.id)), false);
  assert.equal(userDeletedTry.body.data.some((j) => j.id === Number(jobBobPrivate2026Dec.id)), false);

  // Alice CAN restore her own deleted private job (and its linked TrackedJob!)
  const aliceRestoreOwn = await apiCall("POST", `/api/jobs/history/${jobAlicePrivate2026Dec.id}/restore`, {
    token: aliceTok,
  });
  assert.equal(aliceRestoreOwn.status, 200);
  assert.equal(aliceRestoreOwn.body.data.restored, true);
  assert.equal(jobAlicePrivate2026Dec.deleted_at, null);
  assert.equal(aliceTrackedLinked.deletedAt, null);

  // Alice CAN permanently delete her own deleted job (jobAliceGlobalByUser)
  const alicePermDel = await apiCall("DELETE", `/api/jobs/history/${jobAliceGlobalByUser.id}/permanent`, {
    token: aliceTok,
  });
  assert.equal(alicePermDel.status, 200);
  assert.equal(alicePermDel.body.data.permanentlyDeleted, true);
  assert.equal(T.jobs.some((j) => Number(j.id) === Number(jobAliceGlobalByUser.id)), false);

  const auditRes = await apiCall("GET", "/api/admin/audit-logs/deletions", { token: adminTok });
  assert.equal(auditRes.status, 200);
  assert.ok(auditRes.body.data.length >= 4);
  assert.ok(auditRes.body.data.some((l) => l.reason === "Policy moderation"));
  assert.ok(auditRes.body.data.some((l) => l.deletionType === "PERMANENT_DELETE"));

  // Admin restores jobAdminGlobal2025Mar
  const restoreRes = await apiCall("POST", `/api/jobs/history/${jobAdminGlobal2025Mar.id}/restore`, {
    token: adminTok,
  });
  assert.equal(restoreRes.status, 200);
  assert.equal(restoreRes.body.data.restored, true);
  assert.equal(jobAdminGlobal2025Mar.deleted_at, null);

  // Restoring again returns 409 already active
  const restoreAgain = await apiCall("POST", `/api/jobs/history/${jobAdminGlobal2025Mar.id}/restore`, {
    token: adminTok,
  });
  assert.equal(restoreAgain.status, 409);

  // Admin permanently deletes Bob's moderated deleted job
  const adminPermDel = await apiCall("DELETE", `/api/jobs/history/${jobBobPrivate2026Dec.id}/permanent`, {
    token: adminTok,
  });
  assert.equal(adminPermDel.status, 200);
  assert.equal(adminPermDel.body.data.permanentlyDeleted, true);
  assert.equal(T.jobs.some((j) => Number(j.id) === Number(jobBobPrivate2026Dec.id)), false);
});

test("6. Bulk delete enforces strict per-item ownership and returns 403 when all selected jobs are unauthorized", async () => {
  // User tries bulk deleting Admin global job only -> 403
  const allForbidden = await apiCall("POST", "/api/jobs/history/bulk-delete", {
    token: aliceTok,
    body: { ids: [Number(jobAdminGlobal2026Dec.id)] },
  });
  assert.equal(allForbidden.status, 403);
  assert.equal(jobAdminGlobal2026Dec.deleted_at, null);

  // User sends mixed [Alice own Nov 2026 private job, Admin Dec 2026 global job] -> deletes own, fails Admin job
  const mixed = await apiCall("POST", "/api/jobs/history/bulk-delete", {
    token: aliceTok,
    body: { ids: [Number(jobAlicePrivate2026Nov.id), Number(jobAdminGlobal2026Dec.id)], reason: "Bulk test" },
  });
  assert.equal(mixed.status, 200);
  assert.equal(mixed.body.summary.deletedCount, 1);
  assert.equal(mixed.body.summary.failedCount, 1);
  assert.equal(mixed.body.deleted[0].id, Number(jobAlicePrivate2026Nov.id));
  assert.equal(mixed.body.failed[0].status, 403);
  assert.equal(jobAdminGlobal2026Dec.deleted_at, null);
});

test("7. PostgreSQL raw query builder path uses parameterized SQL, created_at grouping, and deleted_at IS NULL", async () => {
  const calls = [];
  const fakeSqlDb = {
    async $queryRawUnsafe(sql, ...params) {
      calls.push({ sql: String(sql), params });
      const s = String(sql);
      if (s.includes("EXTRACT(YEAR FROM") && s.includes("GROUP BY 1, 2")) {
        return [{ year: 2026, month: 12, count: 1 }];
      }
      if (s.includes("AS total_active")) {
        return [{ total_active: 1, total_global: 1, total_private: 0, this_month: 1, this_year: 1, deleted_count: 0 }];
      }
      if (s.includes("AS total")) {
        return [{ total: 1 }];
      }
      if (s.includes("SELECT j.id")) {
        return [{ id: jobAdminGlobal2026Dec.id }];
      }
      return [];
    },
    jobs: prisma.jobs,
  };

  const result = await getJobHistory(
    {
      userId: alice.id,
      role: "user",
      search: "Google'; DROP TABLE jobs;--",
      year: "2026",
      month: "12",
      sort: "newest",
      page: 1,
      pageSize: 20,
    },
    fakeSqlDb,
  );

  assert.equal(result.grouped[0].year, 2026);
  assert.equal(result.grouped[0].months[0].month, 12);
  assert.equal(calls.length, 4);
  for (const call of calls) {
    assert.ok(call.sql.includes("j.deleted_at IS NULL"), "Every SQL history query must exclude soft-deleted jobs");
    assert.ok(!call.sql.includes("DROP TABLE"), "Search input must never be interpolated directly into SQL");
  }
  assert.ok(
    calls[0].params.includes("%Google'; DROP TABLE jobs;--%"),
    "Hostile search payload must be safely bound via parameter array",
  );
});

test("8. Prisma 7.10.1 CLI, Client, adapter-pg, prisma.config.ts, and schema datasource configuration remain aligned", () => {
  const fs = require("fs");
  const serverRoot = path.join(__dirname, "..", "..");
  const pkg = JSON.parse(fs.readFileSync(path.join(serverRoot, "package.json"), "utf8"));
  assert.equal(pkg.dependencies.prisma, "7.10.1");
  assert.equal(pkg.dependencies["@prisma/client"], "7.10.1");
  assert.equal(pkg.dependencies["@prisma/adapter-pg"], "7.10.1");
  assert.ok(fs.existsSync(path.join(serverRoot, "prisma.config.ts")), "prisma.config.ts must exist for Prisma 7");

  const schemaText = fs.readFileSync(path.join(serverRoot, "prisma", "schema.prisma"), "utf8");
  assert.match(schemaText, /generator\s+client\s*\{[\s\S]*?provider\s*=\s*"prisma-client"[\s\S]*?output\s*=\s*"\.\.\/generated\/prisma"[\s\S]*?moduleFormat\s*=\s*"cjs"/);
  assert.match(schemaText, /datasource\s+db\s*\{[\s\S]*?provider\s*=\s*"postgresql"/);
  assert.doesNotMatch(schemaText, /datasource\s+db\s*\{[\s\S]*?\burl\s*=/);
});

test("9. Job History & Details redact internal provenance for ordinary users, preserve admin provenance, and reclassify polluted skills", async () => {
  const polluted = add.job({
    title: "Software Engineer Intern",
    company: "Wispr Flow",
    visibility: "GLOBAL",
    created_by_role: "ADMIN",
    owner_user_id: null,
    created_by_user_id: admin.id,
    source_type: "DISCOVERY",
    created_at: new Date("2026-12-06T10:00:00Z"),
  });
  polluted.location = null;
  polluted.remote_type = null;
  polluted.skills = ["JavaScript", "React.js", "Certification", "Letter of recommendation", "Work from home"];
  polluted.salary_text = "₹20,000/month";
  polluted.job_type = "Internship";

  // Ordinary user sees cleaned job info with internal provenance redacted
  const userHist = await apiCall("GET", "/api/jobs/history", { token: aliceTok });
  assert.equal(userHist.status, 200);
  const userCard = userHist.body.data.find((j) => j.id === Number(polluted.id));
  assert.ok(userCard);
  assert.equal(userCard.sourceType, null);
  assert.equal(userCard.ownerLabel, null);
  assert.equal(userCard.createdByRole, null);
  assert.deepEqual(userCard.skills, ["JavaScript", "React"]);
  assert.equal(userCard.workArrangement, "Work from home");
  assert.equal(userCard.compensation, "₹20,000/month");
  assert.ok(userCard.structuredDetails.benefitsAndPerks.some((b) => /Certificate/i.test(b)));
  assert.ok(userCard.structuredDetails.benefitsAndPerks.some((b) => /Letter of recommendation/i.test(b)));

  // Engine job detail endpoint also exposes clean structuredDetails
  const detailRes = await apiCall("GET", `/api/engine/jobs/${polluted.id}`, { token: aliceTok });
  assert.equal(detailRes.status, 200);
  assert.deepEqual(detailRes.body.data.skills, ["JavaScript", "React"]);
  assert.equal(detailRes.body.data.structuredDetails.workArrangement, "Work from home");

  // Admin still retains full internal provenance for administration & audits
  const adminHist = await apiCall("GET", "/api/jobs/history", { token: adminTok });
  assert.equal(adminHist.status, 200);
  const adminCard = adminHist.body.data.find((j) => j.id === Number(polluted.id));
  assert.equal(adminCard.sourceType, "DISCOVERY");
  assert.equal(adminCard.ownerLabel, "Admin / System");
  assert.equal(adminCard.createdByRole, "ADMIN");
});
