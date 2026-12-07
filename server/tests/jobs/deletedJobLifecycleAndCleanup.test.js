const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const express = require("express");
const { Client, Pool } = require("pg");

process.env.JWT_SECRET = "test-recycle-bin-secret";
if (!BigInt.prototype.toJSON) {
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
  if (Array.isArray(where.NOT)) {
    if (where.NOT.some((sub) => matchesCondition(row, sub))) return false;
  }

  for (const [k, v] of Object.entries(where)) {
    if (k === "AND" || k === "OR" || k === "NOT") continue;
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
      if ("lt" in v) {
        if (val == null || new Date(val).getTime() >= new Date(v.lt).getTime()) return false;
      }
      continue;
    }

    const lhs = typeof val === "bigint" ? Number(val) : val;
    const rhs = typeof v === "bigint" ? Number(v) : v;
    if (lhs !== rhs) return false;
  }
  return true;
}

function createLifecycleDb({ onBeforeDeleteJobs } = {}) {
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
    saved: 8000,
    note: 9000,
    reminder: 9500,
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
    applicationHistory: [],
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
    };
  };

  const add = {
    user({ name, email, role = "user", status = "ACTIVE" }) {
      const id = ++seq.user;
      const u = { id, name, email, role, status, tokenVersion: 0, createdAt: new Date("2026-11-01T00:00:00Z") };
      T.users.push(u);
      return u;
    },
    company(name) {
      const id = ++seq.company;
      const c = { id, name, normalized_name: name.toLowerCase(), domain: `${name.toLowerCase()}.com` };
      T.companies.push(c);
      return c;
    },
    source(name = "linkedin", scope = "global") {
      const id = ++seq.source;
      const s = { id, name, base_url: `https://${name}.com`, scope };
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
      created_at = new Date("2026-11-15T10:00:00Z"),
      deleted_at = null,
      deleted_by = null,
      deletion_reason = null,
      status = "new",
      canonical_job_id = null,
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
        description: `${title} description`,
        location: "Remote",
        remote_type: "remote",
        experience_level: "Senior",
        job_type: "Full-time",
        salary_text: null,
        skills: ["Node.js"],
        visibility,
        created_by_role,
        owner_user_id,
        created_by_user_id,
        source_type,
        source_id,
        source_url: `https://example.com/jobs/${id}`,
        external_job_id,
        canonical_job_id: canonical_job_id != null ? BigInt(canonical_job_id) : id,
        platform: "linkedin",
        status,
        posted_at: created_at,
        scraped_at: created_at,
        created_at,
        deleted_at,
        deleted_by,
        deletion_reason,
      };
      T.jobs.push(row);
      return row;
    },
    tracked({ userId, company, role, status = "Applied", engineJobId = null, applicationDate = new Date("2026-11-15T10:00:00Z"), deletedAt = null }) {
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
        notes: "",
        sourceName: "manual",
        createdAt: applicationDate,
        updatedAt: applicationDate,
        deletedAt,
        deletedBy: null,
        deletionReason: null,
      };
      T.trackedJobs.push(row);
      return row;
    },
    saved({ userId, jobId }) {
      const row = { id: ++seq.saved, userId, jobId: BigInt(jobId), createdAt: new Date() };
      T.savedJobs.push(row);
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
      async findUnique() { return null; },
      async findMany() { return []; },
    },
    companies: {
      async count({ where } = {}) { return T.companies.filter((c) => matchesCondition(c, where)).length; },
      async findMany({ where } = {}) { return T.companies.filter((c) => matchesCondition(c, where)); },
    },
    job_sources: {
      async count({ where } = {}) { return T.sources.filter((s) => matchesCondition(s, where)).length; },
    },
    scrapeRun: {
      async count() { return 0; },
    },
    user_profile: {
      async findUnique({ where }) { return T.userProfiles.find((p) => p.user_id === where.user_id) || null; },
    },
    savedJob: {
      async findMany({ where } = {}) { return T.savedJobs.filter((s) => matchesCondition(s, where)); },
    },
    jobNote: {
      async findMany({ where } = {}) { return T.jobNotes.filter((n) => matchesCondition(n, where)); },
    },
    jobReminder: {
      async findMany({ where } = {}) { return T.jobReminders.filter((r) => matchesCondition(r, where)); },
    },
    applicationHistory: {
      async findMany({ where } = {}) { return T.applicationHistory.filter((h) => matchesCondition(h, where)); },
    },
    applications: {
      async count({ where } = {}) { return T.applications.filter((a) => matchesCondition(a, where)).length; },
      async findMany({ where } = {}) { return T.applications.filter((a) => matchesCondition(a, where)); },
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
        if (orderBy && "deleted_at" in orderBy) {
          rows = rows.sort((a, b) => new Date(a.deleted_at || 0) - new Date(b.deleted_at || 0));
        } else if (orderBy) {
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
        if (typeof onBeforeDeleteJobs === "function") {
          await onBeforeDeleteJobs({ where, T });
        }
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
          T.savedJobs = T.savedJobs.filter((s) => !removedSet.has(String(s.jobId)));
          T.jobNotes = T.jobNotes.filter((n) => !removedSet.has(String(n.jobId)));
          T.jobReminders = T.jobReminders.filter((r) => !removedSet.has(String(r.jobId)));
        }
        return { count: removed.length };
      },
    },
    trackedJob: {
      async findFirst({ where } = {}) { return T.trackedJobs.find((t) => matchesCondition(t, where)) || null; },
      async findUnique({ where }) { return T.trackedJobs.find((t) => t.id === Number(where.id)) || null; },
      async findMany({ where } = {}) { return T.trackedJobs.filter((t) => matchesCondition(t, where)); },
      async count({ where } = {}) { return T.trackedJobs.filter((t) => matchesCondition(t, where)).length; },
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
        const row = { id: ++seq.delLog, ...data };
        T.jobDeletionLogs.push(row);
        return row;
      },
      async count() { return T.jobDeletionLogs.length; },
      async findMany({ skip = 0, take = 25 } = {}) {
        return [...T.jobDeletionLogs]
          .sort((a, b) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime() || b.id - a.id)
          .slice(skip, skip + take)
          .map((r) => ({ ...r, deletedBy: T.users.find((u) => u.id === r.deletedByUserId) || null }));
      },
    },
    systemActivity: {
      async create({ data }) {
        const row = { id: ++seq.activity, ...data, createdAt: new Date() };
        T.systemActivities.push(row);
        return row;
      },
      async findMany() { return T.systemActivities; },
    },
    async query(sql, params = []) {
      const normalized = String(sql).replace(/\s+/g, " ");
      const userId = Number(params[0]);
      if (normalized.includes("FROM tracked_jobs")) {
        const active = T.trackedJobs.filter((t) => t.userId === userId && t.deletedAt == null);
        return {
          rows: [
            {
              total_applications: active.length,
              responses: 0,
              interviews: 0,
              offers: 0,
              response_rate_pct: null,
              applied_to_interview_pct: null,
              interview_to_offer_pct: null,
              applied_to_offer_pct: null,
            },
          ],
        };
      }
      return { rows: [] };
    },
  };

  return { T, add, prisma };
}

const { T, add, prisma } = createLifecycleDb();
prisma.query = prisma.query.bind(prisma);

const prismaLibId = require.resolve("../../lib/prisma");
const prevPrismaCache = require.cache[prismaLibId];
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
const dashboardRoutes = require("../../routes/dashboardRoutes");
const engineJobsRoutes = require("../../routes/engineJobsRoutes");
const { restoreSoftDeletedJob } = require("../../services/jobHistoryService");
const { purgeExpiredDeletedJobs } = require("../../services/deletedJobCleanupService");

const app = express();
app.use(express.json());
app.use("/api/jobs", jobRoutes);
app.use("/api/admin", auth, requireAdmin, adminRoutes);
app.use("/api/dashboard", auth, dashboardRoutes);
app.use("/api/engine/jobs", auth, engineJobsRoutes);

let server;
let base;
test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => {
  server.close();
  if (prevPrismaCache) require.cache[prismaLibId] = prevPrismaCache;
  else delete require.cache[prismaLibId];
});

const tokenFor = (user) =>
  jwt.sign({ id: user.id, role: user.role, tv: 0 }, process.env.JWT_SECRET, { expiresIn: "1h" });

async function apiCall(method, urlPath, { token, body, headers = {} } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { token } : {}),
      ...headers,
    },
    body: body !== undefined && method !== "GET" ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

const admin = add.user({ name: "Root Admin", email: "admin@lifecycle.test", role: "admin" });
const alice = add.user({ name: "Alice User", email: "alice@lifecycle.test", role: "user" });
const bob = add.user({ name: "Bob User", email: "bob@lifecycle.test", role: "user" });
const adminTok = tokenFor(admin);
const aliceTok = tokenFor(alice);
const bobTok = tokenFor(bob);

const globalJob1 = add.job({
  title: "Global Backend Architect",
  company: "CloudScale",
  visibility: "GLOBAL",
  created_by_role: "ADMIN",
  owner_user_id: null,
  created_by_user_id: admin.id,
});
const globalJob2 = add.job({
  title: "Global Staff SRE",
  company: "Datadog",
  visibility: "GLOBAL",
  created_by_role: "ADMIN",
  owner_user_id: null,
  created_by_user_id: admin.id,
});
const aliceJob1 = add.job({
  title: "Alice Private Node Dev",
  company: "Stripe",
  visibility: "PRIVATE",
  created_by_role: "USER",
  owner_user_id: alice.id,
  created_by_user_id: alice.id,
  source_type: "MANUAL",
});
const aliceJob2 = add.job({
  title: "Alice Private Email Role",
  company: "Linear",
  visibility: "PRIVATE",
  created_by_role: "USER",
  owner_user_id: alice.id,
  created_by_user_id: alice.id,
  source_type: "EMAIL",
});
const bobJob1 = add.job({
  title: "Bob Private AI Role",
  company: "Anthropic",
  visibility: "PRIVATE",
  created_by_role: "USER",
  owner_user_id: bob.id,
  created_by_user_id: bob.id,
  source_type: "BROWSER_EXTENSION",
});

// Tracked jobs + bookmarks + match scores to verify stats consistency and cascade/unlink behavior
const aliceTracked1 = add.tracked({
  userId: alice.id,
  company: "Stripe",
  role: "Alice Private Node Dev",
  engineJobId: aliceJob1.id,
});
const aliceTrackedGlobal = add.tracked({
  userId: alice.id,
  company: "CloudScale",
  role: "Global Backend Architect",
  engineJobId: globalJob1.id,
});
add.saved({ userId: alice.id, jobId: aliceJob1.id });
add.profileAndMatch({ userId: alice.id, jobId: aliceJob1.id, score: 91 });

test("Scenarios 1-9 & 16: Full soft-delete, restore, permanent delete, isolation & dashboard count consistency across Admin and User panels", async () => {
  // Baseline counts
  const adminOverview0 = await apiCall("GET", "/api/admin/overview", { token: adminTok });
  const aliceDash0 = await apiCall("GET", "/api/dashboard/summary", { token: aliceTok });
  const aliceHist0 = await apiCall("GET", "/api/jobs/history", { token: aliceTok });
  assert.equal(adminOverview0.body.data.totalJobs, 5);
  assert.equal(aliceDash0.body.data.totalVisibleJobs, 4); // 2 global + 2 alice private
  assert.equal(aliceDash0.body.data.manualJobsCount, 1);
  assert.equal(aliceDash0.body.data.bookmarkedCount, 1);
  assert.equal(aliceHist0.body.stats.deletedJobsCount, 0);

  // 1. Admin soft-deletes globalJob1 -> disappears from active listings, appears in Admin Deleted Jobs (NOT User Deleted Jobs)
  const adminSoftDel = await apiCall("DELETE", `/api/jobs/history/${globalJob1.id}`, {
    token: adminTok,
    body: { reason: "Expired opening" },
  });
  assert.equal(adminSoftDel.status, 200);
  assert.ok(globalJob1.deleted_at instanceof Date);

  const adminActiveAfter1 = await apiCall("GET", "/api/jobs/history", { token: adminTok });
  assert.equal(adminActiveAfter1.body.data.some((j) => j.id === Number(globalJob1.id)), false);
  assert.equal(adminActiveAfter1.body.stats.totalActiveJobs, 4);
  assert.equal(adminActiveAfter1.body.stats.deletedJobsCount, 1);

  const adminDeletedAfter1 = await apiCall("GET", "/api/jobs/history?onlyDeleted=true", { token: adminTok });
  assert.equal(adminDeletedAfter1.body.data.length, 1);
  assert.equal(adminDeletedAfter1.body.data[0].id, Number(globalJob1.id));
  assert.equal(adminDeletedAfter1.body.data[0].canRestore, true);
  assert.equal(adminDeletedAfter1.body.data[0].canPermanentDelete, true);

  // Alice's Deleted Jobs MUST NOT show Admin's deleted global job
  const aliceDeletedAfter1 = await apiCall("GET", "/api/jobs/history?onlyDeleted=true", { token: aliceTok });
  assert.equal(aliceDeletedAfter1.body.data.length, 0);
  assert.equal(aliceDeletedAfter1.body.stats.deletedJobsCount, 0);

  // 2. User (Alice) soft-deletes her own job (aliceJob1) -> disappears from active, moves to Alice's Deleted Jobs
  const aliceSoftDel = await apiCall("DELETE", `/api/jobs/history/${aliceJob1.id}`, {
    token: aliceTok,
    body: { reason: "Withdrew application" },
  });
  assert.equal(aliceSoftDel.status, 200);
  assert.ok(aliceTracked1.deletedAt != null);

  const aliceActiveAfter2 = await apiCall("GET", "/api/jobs/history", { token: aliceTok });
  assert.equal(aliceActiveAfter2.body.data.some((j) => j.id === Number(aliceJob1.id)), false);
  assert.equal(aliceActiveAfter2.body.stats.totalActiveJobs, 2); // globalJob2 + aliceJob2
  assert.equal(aliceActiveAfter2.body.stats.deletedJobsCount, 1);

  const aliceDashAfter2 = await apiCall("GET", "/api/dashboard/summary", { token: aliceTok });
  assert.equal(aliceDashAfter2.body.data.totalVisibleJobs, 2);
  assert.equal(aliceDashAfter2.body.data.manualJobsCount, 0);
  assert.equal(aliceDashAfter2.body.data.bookmarkedCount, 0);

  const aliceDeletedAfter2 = await apiCall("GET", "/api/jobs/history?onlyDeleted=true", { token: aliceTok });
  assert.equal(aliceDeletedAfter2.body.data.length, 1);
  assert.equal(aliceDeletedAfter2.body.data[0].id, Number(aliceJob1.id));
  assert.equal(aliceDeletedAfter2.body.data[0].canRestore, true);
  assert.equal(aliceDeletedAfter2.body.data[0].canPermanentDelete, true);

  // 9. Unauthorized users cannot restore or permanently delete another user's or admin's deleted job
  assert.equal((await apiCall("POST", `/api/jobs/history/${aliceJob1.id}/restore`, { token: bobTok })).status, 403);
  assert.equal((await apiCall("DELETE", `/api/jobs/history/${aliceJob1.id}/permanent`, { token: bobTok })).status, 403);
  assert.equal((await apiCall("POST", `/api/jobs/history/${globalJob1.id}/restore`, { token: aliceTok })).status, 403);
  assert.equal((await apiCall("DELETE", `/api/jobs/history/${globalJob1.id}/permanent`, { token: aliceTok })).status, 403);

  // Cannot permanently delete an active (non-soft-deleted) job -> 409
  assert.equal((await apiCall("DELETE", `/api/jobs/history/${aliceJob2.id}/permanent`, { token: aliceTok })).status, 409);

  // 6. User restores her own deleted job (aliceJob1) -> deleted_at = null, back in active listings & dashboard counts
  const aliceRestore = await apiCall("POST", `/api/jobs/history/${aliceJob1.id}/restore`, { token: aliceTok });
  assert.equal(aliceRestore.status, 200);
  assert.equal(aliceJob1.deleted_at, null);
  assert.equal(aliceTracked1.deletedAt, null);

  const aliceDashAfterRestore = await apiCall("GET", "/api/dashboard/summary", { token: aliceTok });
  assert.equal(aliceDashAfterRestore.body.data.totalVisibleJobs, 3);
  assert.equal(aliceDashAfterRestore.body.data.manualJobsCount, 1);
  assert.equal(aliceDashAfterRestore.body.data.bookmarkedCount, 1);

  // 5. Admin restores globalJob1 -> returns to active listings
  const adminRestore = await apiCall("POST", `/api/jobs/history/${globalJob1.id}/restore`, { token: adminTok });
  assert.equal(adminRestore.status, 200);
  assert.equal(globalJob1.deleted_at, null);

  // 8. User soft-deletes aliceJob2 and permanently deletes it -> gone from DB & Deleted Jobs, counts accurate
  assert.equal((await apiCall("DELETE", `/api/jobs/history/${aliceJob2.id}`, { token: aliceTok })).status, 200);
  const alicePermDel = await apiCall("DELETE", `/api/jobs/history/${aliceJob2.id}/permanent`, { token: aliceTok });
  assert.equal(alicePermDel.status, 200);
  assert.equal(alicePermDel.body.data.permanentlyDeleted, true);
  assert.equal(T.jobs.some((j) => Number(j.id) === Number(aliceJob2.id)), false);
  // Deleting again returns 404
  assert.equal((await apiCall("DELETE", `/api/jobs/history/${aliceJob2.id}/permanent`, { token: aliceTok })).status, 404);

  // 7. Admin soft-deletes globalJob1 and permanently deletes it; Alice's tracked application link is safely nulled, NOT deleted!
  assert.equal((await apiCall("DELETE", `/api/jobs/history/${globalJob1.id}`, { token: adminTok })).status, 200);
  const adminPermDel = await apiCall("DELETE", `/api/jobs/history/${globalJob1.id}/permanent`, { token: adminTok });
  assert.equal(adminPermDel.status, 200);
  assert.equal(T.jobs.some((j) => Number(j.id) === Number(globalJob1.id)), false);
  assert.equal(aliceTrackedGlobal.engineJobId, null, "Global job permanent delete preserves user tracked application with nulled link");

  const adminOverviewEnd = await apiCall("GET", "/api/admin/overview", { token: adminTok });
  const adminHistEnd = await apiCall("GET", "/api/jobs/history", { token: adminTok });
  assert.equal(adminOverviewEnd.body.data.totalJobs, 3); // globalJob2, aliceJob1, bobJob1
  assert.equal(adminHistEnd.body.stats.totalActiveJobs, 3);
  assert.equal(adminHistEnd.body.stats.deletedJobsCount, 0);
});

test("Scenarios 10-15: 30-day automatic UTC cleanup boundary precision, restored exclusion, idempotency, and cron endpoints", async () => {
  const fixedNow = new Date("2026-12-31T12:00:00.000Z");
  const msDay = 24 * 60 * 60 * 1000;

  const activeAdmin = add.job({
    title: "Active Admin Job",
    company: "ActiveCo",
    visibility: "GLOBAL",
    created_by_role: "ADMIN",
    deleted_at: null,
  });
  const recent29d = add.job({
    title: "Deleted 29d 23h 59m ago",
    company: "RecentCo",
    visibility: "PRIVATE",
    created_by_role: "USER",
    owner_user_id: alice.id,
    created_by_user_id: alice.id,
    deleted_at: new Date(fixedNow.getTime() - (30 * msDay - 60_000)),
  });
  const exact30dAdmin = add.job({
    title: "Deleted exactly 30d ago (Admin)",
    company: "ExactCo",
    visibility: "GLOBAL",
    created_by_role: "ADMIN",
    deleted_at: new Date(fixedNow.getTime() - 30 * msDay),
  });
  const older35dUser = add.job({
    title: "Deleted 35d ago (User)",
    company: "OldUserCo",
    visibility: "PRIVATE",
    created_by_role: "USER",
    owner_user_id: bob.id,
    created_by_user_id: bob.id,
    deleted_at: new Date(fixedNow.getTime() - 35 * msDay),
  });
  const olderUserTracked = add.tracked({
    userId: bob.id,
    company: "OldUserCo",
    role: "Deleted 35d ago (User)",
    engineJobId: older35dUser.id,
    deletedAt: new Date(fixedNow.getTime() - 35 * msDay),
  });
  const toRestoreOld = add.job({
    title: "Deleted 35d ago then restored",
    company: "SavedCo",
    visibility: "PRIVATE",
    created_by_role: "USER",
    owner_user_id: alice.id,
    created_by_user_id: alice.id,
    deleted_at: new Date(fixedNow.getTime() - 35 * msDay),
  });

  // Restore `toRestoreOld` BEFORE cleanup runs -> must be excluded from automatic deletion!
  const rest = await restoreSoftDeletedJob({ jobId: Number(toRestoreOld.id), actor: { id: alice.id, role: "user" } }, prisma);
  assert.equal(rest.restored, true);
  assert.equal(toRestoreOld.deleted_at, null);

  const logs = [];
  const spyLogger = { info: (m) => logs.push(m), error: (m) => logs.push(m) };

  const res1 = await purgeExpiredDeletedJobs({ now: fixedNow, batchSize: 1, logger: spyLogger }, prisma);
  assert.equal(res1.ok, true);
  assert.equal(res1.deletedJobs, 2); // exact30dAdmin + older35dUser
  assert.equal(res1.deletedTrackedJobs, 1); // olderUserTracked

  // Verify retained vs removed
  assert.ok(T.jobs.some((j) => j.id === activeAdmin.id), "10. Active job must never be removed");
  assert.ok(T.jobs.some((j) => j.id === recent29d.id), "11. < 30 days deleted job must be retained");
  assert.equal(T.jobs.some((j) => j.id === exact30dAdmin.id), false, "12. Exactly 30 days deleted job must be removed");
  assert.equal(T.jobs.some((j) => j.id === older35dUser.id), false, "13. > 30 days deleted job must be removed");
  assert.equal(T.trackedJobs.some((t) => t.id === olderUserTracked.id), false);
  assert.ok(T.jobs.some((j) => j.id === toRestoreOld.id), "14. Restored job must never be deleted by cleanup");
  assert.ok(logs.some((l) => l.includes("deletedJobs=2")));

  // 15. Cleanup can run repeatedly without errors (idempotent)
  const res2 = await purgeExpiredDeletedJobs({ now: fixedNow, logger: spyLogger }, prisma);
  assert.equal(res2.ok, true);
  assert.equal(res2.deletedJobs, 0);
  assert.equal(res2.deletedTrackedJobs, 0);

  // Cron endpoint authentication checks
  delete process.env.CRON_SECRET;
  assert.equal((await apiCall("POST", "/api/jobs/cleanup-expired")).status, 404);
  process.env.CRON_SECRET = "super-secret-cron-token";
  assert.equal((await apiCall("POST", "/api/jobs/cleanup-expired", { headers: { "x-cron-secret": "wrong" } })).status, 401);
  const cronOk = await apiCall("POST", "/api/jobs/cleanup-expired", { headers: { "x-cron-secret": "super-secret-cron-token" } });
  assert.equal(cronOk.status, 200);
  assert.equal(cronOk.body.ok, true);
  delete process.env.CRON_SECRET;

  // Admin manual cleanup endpoint checks RBAC
  assert.equal((await apiCall("POST", "/api/jobs/history/cleanup", { token: aliceTok })).status, 403);
  assert.equal((await apiCall("POST", "/api/jobs/history/cleanup", { token: adminTok })).status, 200);

  // Cleanup handles DB failures gracefully without crashing
  const brokenDb = {
    jobs: {
      findMany: async () => {
        throw new Error("DB temporary outage");
      },
    },
  };
  const failRes = await purgeExpiredDeletedJobs({ now: fixedNow, logger: spyLogger }, brokenDb);
  assert.equal(failRes.ok, false);
  assert.match(failRes.error, /DB temporary outage/);

  // Overlapping cleanup executions are prevented cleanly
  let releaseFirst;
  const gate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const slowDb = {
    jobs: {
      findMany: async () => {
        await gate;
        return [];
      },
    },
  };
  const firstRun = purgeExpiredDeletedJobs({ now: fixedNow, logger: spyLogger }, slowDb);
  const overlapRun = await purgeExpiredDeletedJobs({ now: fixedNow, logger: spyLogger }, slowDb);
  assert.equal(overlapRun.skipped, true);
  assert.equal(overlapRun.reason, "already_running");
  releaseFirst();
  const firstFinished = await firstRun;
  assert.equal(firstFinished.ok, true);
});

test("User Applied/Tracked job soft-delete moves linked private job to Deleted Jobs and supports Restore & Permanent Delete", async () => {
  const userTracked = add.tracked({
    userId: alice.id,
    company: "Figma",
    role: "Tracked Private Role",
    engineJobId: aliceJob1.id,
  });

  // Soft-delete via DELETE /api/jobs/:trackedId (Dashboard / Applied Jobs flow)
  const delRes = await apiCall("DELETE", `/api/jobs/${userTracked.id}`, {
    token: aliceTok,
    body: { reason: "Removed from tracker" },
  });
  assert.equal(delRes.status, 200);
  assert.ok(userTracked.deletedAt != null);
  assert.ok(aliceJob1.deleted_at != null);

  // Appears in Alice's Deleted Jobs in Job History
  const deletedHist = await apiCall("GET", "/api/jobs/history?onlyDeleted=true", { token: aliceTok });
  assert.equal(deletedHist.body.data.some((j) => j.id === Number(aliceJob1.id)), true);

  // Restore via Job History restores both jobs row and trackedJob row
  const restRes = await apiCall("POST", `/api/jobs/history/${aliceJob1.id}/restore`, { token: aliceTok });
  assert.equal(restRes.status, 200);
  assert.equal(aliceJob1.deleted_at, null);
  assert.equal(userTracked.deletedAt, null);

  // Soft-delete again, then permanently delete -> removes both jobs row and trackedJob row
  assert.equal((await apiCall("DELETE", `/api/jobs/${userTracked.id}`, { token: aliceTok })).status, 200);
  const permRes = await apiCall("DELETE", `/api/jobs/history/${aliceJob1.id}/permanent`, { token: aliceTok });
  assert.equal(permRes.status, 200);
  assert.equal(T.jobs.some((j) => Number(j.id) === Number(aliceJob1.id)), false);
  assert.equal(T.trackedJobs.some((t) => t.id === userTracked.id), false);
});

test("Scenario 17: Concurrent restore and automatic cleanup operations do not corrupt data", async () => {
  const now = new Date("2026-12-31T12:00:00.000Z");
  const expiredAt = new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000);

  // Isolated DB where a concurrent restore runs right before deleteMany in cleanup!
  let triggeredConcurrentRestore = false;
  let racedJob;
  let racedTracked;
  const raceSetup = createLifecycleDb({
    onBeforeDeleteJobs: async () => {
      if (!triggeredConcurrentRestore) {
        triggeredConcurrentRestore = true;
        await restoreSoftDeletedJob(
          { jobId: Number(racedJob.id), actor: { id: 1, role: "user" } },
          raceSetup.prisma,
        );
      }
    },
  });

  const u = raceSetup.add.user({ name: "Race User", email: "race@test.dev", role: "user" });
  u.id = 1;
  racedJob = raceSetup.add.job({
    title: "Raced Restore Job",
    company: "RaceCo",
    visibility: "PRIVATE",
    created_by_role: "USER",
    owner_user_id: u.id,
    created_by_user_id: u.id,
    deleted_at: expiredAt,
  });
  racedTracked = raceSetup.add.tracked({
    userId: u.id,
    company: "RaceCo",
    role: "Raced Restore Job",
    engineJobId: racedJob.id,
    deletedAt: expiredAt,
  });

  const cleanupRes = await purgeExpiredDeletedJobs(
    { now, logger: { info() {}, error() {} } },
    raceSetup.prisma,
  );
  assert.equal(cleanupRes.ok, true);
  assert.equal(cleanupRes.deletedJobs, 0, "Concurrently restored job must NOT be deleted by cleanup");
  assert.equal(raceSetup.T.jobs.length, 1);
  assert.equal(raceSetup.T.jobs[0].deleted_at, null);
  assert.equal(raceSetup.T.trackedJobs.length, 1);
  assert.equal(raceSetup.T.trackedJobs[0].deletedAt, null);
  assert.equal(racedTracked.deletedAt, null);

  // Reverse race: cleanup deletes first, concurrent restore fails cleanly with 404/409
  const db2 = createLifecycleDb();
  const u2 = db2.add.user({ name: "Race2", email: "race2@test.dev", role: "user" });
  const job2 = db2.add.job({
    title: "Deleted First",
    company: "Race2Co",
    visibility: "PRIVATE",
    created_by_role: "USER",
    owner_user_id: u2.id,
    created_by_user_id: u2.id,
    deleted_at: expiredAt,
  });
  const [cRes, rRes] = await Promise.all([
    purgeExpiredDeletedJobs({ now, logger: { info() {}, error() {} } }, db2.prisma),
    restoreSoftDeletedJob({ jobId: Number(job2.id), actor: { id: u2.id, role: "user" } }, db2.prisma)
      .then(() => ({ ok: true }))
      .catch((err) => ({ ok: false, status: err.status })),
  ]);
  assert.equal(cRes.ok, true);
  if (cRes.deletedJobs === 1) {
    assert.equal(rRes.ok, false);
    assert.ok([404, 409].includes(rRes.status));
    assert.equal(db2.T.jobs.length, 0);
  } else {
    assert.equal(rRes.ok, true);
    assert.equal(db2.T.jobs[0].deleted_at, null);
  }
});

// Real PostgreSQL verification when TEST_DATABASE_URL is available (runs in CI on Postgres 16)
const PG_URL = process.env.TEST_DATABASE_URL;
const pgSkip = !PG_URL && "set TEST_DATABASE_URL to run the real-Postgres 30-day cleanup & FK cascade tests";

test("Real PostgreSQL: 30-day cleanup, FOR UPDATE SKIP LOCKED, canonical_job_id, and FK cascades", { skip: pgSkip }, async () => {
  const adminClient = new Client({ connectionString: PG_URL });
  await adminClient.connect();
  const dbName = `tt_recycle_${process.pid}_${Date.now()}`;
  await adminClient.query(`CREATE DATABASE ${dbName}`);
  const u = new URL(PG_URL);
  u.pathname = `/${dbName}`;
  const pool = new Pool({ connectionString: u.toString() });

  try {
    const migDir = path.join(__dirname, "..", "..", "prisma", "migrations");
    const dirs = fs.readdirSync(migDir).filter((d) => fs.statSync(path.join(migDir, d)).isDirectory()).sort();
    for (const d of dirs) {
      await pool.query(fs.readFileSync(path.join(migDir, d, "migration.sql"), "utf8"));
    }

    const uAdmin = (await pool.query("INSERT INTO users (name, email, password, role) VALUES ('Admin','a@pg.t','h','admin') RETURNING id")).rows[0].id;
    const uUser = (await pool.query("INSERT INTO users (name, email, password, role) VALUES ('User','u@pg.t','h','user') RETURNING id")).rows[0].id;
    const compId = (await pool.query("INSERT INTO companies (name, normalized_name) VALUES ('PgCo','pgco') RETURNING id")).rows[0].id;
    const srcGlobal = (await pool.query("INSERT INTO job_sources (name, scope) VALUES ('linkedin','global') ON CONFLICT (name) DO UPDATE SET scope='global' RETURNING id")).rows[0].id;
    const srcPrivate = (await pool.query("INSERT INTO job_sources (name, scope) VALUES ('manual','private') ON CONFLICT (name) DO UPDATE SET scope='private' RETURNING id")).rows[0].id;

    const now = new Date("2026-12-31T00:00:00.000Z");
    const dayMs = 24 * 60 * 60 * 1000;
    const expiredTs = new Date(now.getTime() - 30 * dayMs);
    const recentTs = new Date(now.getTime() - 29 * dayMs);

    const jExpiredGlobal = (await pool.query(
      `INSERT INTO jobs (company_id,title,normalized_title,description,source_id,source_url,content_hash,visibility,created_by_role,owner_user_id,created_by_user_id,deleted_at)
       VALUES ($1,'Expired Global','expired global','desc',$2,'https://x/1','h1','GLOBAL','ADMIN',NULL,$3,$4) RETURNING id`,
      [compId, srcGlobal, uAdmin, expiredTs],
    )).rows[0].id;
    await pool.query("UPDATE jobs SET canonical_job_id = $1 WHERE id = $1", [jExpiredGlobal]);

    const jExpiredPrivate = (await pool.query(
      `INSERT INTO jobs (company_id,title,normalized_title,description,source_id,source_url,content_hash,visibility,created_by_role,owner_user_id,created_by_user_id,deleted_at)
       VALUES ($1,'Expired Private','expired private','desc',$2,'https://x/2','h2','PRIVATE','USER',$3,$3,$4) RETURNING id`,
      [compId, srcPrivate, uUser, expiredTs],
    )).rows[0].id;
    await pool.query("UPDATE jobs SET canonical_job_id = $1 WHERE id = $1", [jExpiredPrivate]);

    const jRecentPrivate = (await pool.query(
      `INSERT INTO jobs (company_id,title,normalized_title,description,source_id,source_url,content_hash,visibility,created_by_role,owner_user_id,created_by_user_id,deleted_at)
       VALUES ($1,'Recent Private','recent private','desc',$2,'https://x/3','h3','PRIVATE','USER',$3,$3,$4) RETURNING id`,
      [compId, srcPrivate, uUser, recentTs],
    )).rows[0].id;

    // User tracked the global job (still active!) and the expired private job (soft-deleted)
    await pool.query(
      "INSERT INTO tracked_jobs (user_id, company, role, engine_job_id, deleted_at) VALUES ($1, 'PgCo', 'Global', $2, NULL), ($1, 'PgCo', 'Priv', $3, $4)",
      [uUser, jExpiredGlobal, jExpiredPrivate, expiredTs],
    );
    await pool.query("INSERT INTO saved_jobs (user_id, job_id) VALUES ($1, $2)", [uUser, jExpiredGlobal]);

    // Build minimal Prisma-compatible adapter over real pg pool to test real SQL FOR UPDATE SKIP LOCKED path
    const realSqlAdapter = {
      async $transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const tx = {
            $queryRawUnsafe: async (sql, ...params) => (await client.query(sql, params)).rows,
            jobs: {
              findMany: async ({ where }) => {
                const ids = (where?.id?.in || []).map(Number);
                if (!ids.length) return [];
                const rows = (await client.query(
                  `SELECT j.*, c.name AS _comp_name FROM jobs j LEFT JOIN companies c ON c.id = j.company_id
                   WHERE j.id = ANY($1::bigint[]) AND j.deleted_at IS NOT NULL AND j.deleted_at <= $2::timestamptz`,
                  [ids, where.deleted_at.lte],
                )).rows;
                return rows.map((r) => ({ ...r, companies: r._comp_name ? { name: r._comp_name } : null }));
              },
              updateMany: async ({ where, data }) => {
                if (data.canonical_job_id === null && where?.canonical_job_id?.in) {
                  const r = await client.query("UPDATE jobs SET canonical_job_id = NULL WHERE canonical_job_id = ANY($1::bigint[])", [where.canonical_job_id.in.map(Number)]);
                  return { count: r.rowCount };
                }
                return { count: 0 };
              },
              deleteMany: async ({ where }) => {
                const r = await client.query(
                  "DELETE FROM jobs WHERE id = ANY($1::bigint[]) AND deleted_at IS NOT NULL AND deleted_at <= $2::timestamptz",
                  [where.id.in.map(Number), where.deleted_at.lte],
                );
                return { count: r.rowCount };
              },
            },
            trackedJob: {
              deleteMany: async ({ where }) => {
                if (where.userId && where.engineJobId) {
                  const r = await client.query(
                    "DELETE FROM tracked_jobs WHERE user_id = $1 AND engine_job_id = $2 AND deleted_at IS NOT NULL AND deleted_at <= $3::timestamptz",
                    [where.userId, Number(where.engineJobId), where.deletedAt.lte],
                  );
                  return { count: r.rowCount };
                }
                const r = await client.query(
                  "DELETE FROM tracked_jobs WHERE id = ANY($1::int[]) AND deleted_at IS NOT NULL AND deleted_at <= $2::timestamptz",
                  [where.id.in, where.deletedAt.lte],
                );
                return { count: r.rowCount };
              },
              updateMany: async ({ where, data }) => {
                const r = await client.query("UPDATE tracked_jobs SET engine_job_id = NULL WHERE engine_job_id = ANY($1::bigint[])", [where.engineJobId.in.map(Number)]);
                return { count: r.rowCount };
              },
            },
            applications: { count: async () => 0, findMany: async () => [] },
            jobDeletionLog: {
              create: async ({ data }) => {
                await client.query(
                  `INSERT INTO job_deletion_logs (job_id, tracked_job_id, deleted_by_user_id, deleted_by_role, deletion_type, job_visibility, job_owner_user_id, job_title, company_name, reason, deleted_at)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
                  [data.jobId ? Number(data.jobId) : null, data.trackedJobId, data.deletedByUserId, data.deletedByRole, data.deletionType, data.jobVisibility, data.jobOwnerUserId, data.jobTitle, data.companyName, data.reason, data.deletedAt],
                );
              },
            },
            systemActivity: { create: async () => ({}) },
          };
          const out = await fn(tx);
          await client.query("COMMIT");
          return out;
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        } finally {
          client.release();
        }
      },
      $queryRawUnsafe: async (sql, ...params) => (await pool.query(sql, params)).rows,
      trackedJob: {
        deleteMany: async ({ where }) => {
          const r = await pool.query(
            "DELETE FROM tracked_jobs WHERE id = ANY($1::int[]) AND deleted_at IS NOT NULL AND deleted_at <= $2::timestamptz",
            [where.id.in, where.deletedAt.lte],
          );
          return { count: r.rowCount };
        },
      },
      systemActivity: { create: async () => ({}) },
    };

    const pgRes = await purgeExpiredDeletedJobs({ now, logger: { info() {}, error() {} } }, realSqlAdapter);
    assert.equal(pgRes.ok, true);
    assert.equal(pgRes.deletedJobs, 2);
    assert.equal(pgRes.deletedTrackedJobs, 1);

    const remainingJobs = (await pool.query("SELECT id FROM jobs")).rows.map((r) => String(r.id));
    assert.deepEqual(remainingJobs, [String(jRecentPrivate)]);

    // User's active TrackedJob for the global job survived with engine_job_id nulled!
    const remainingTracked = (await pool.query("SELECT role, engine_job_id FROM tracked_jobs")).rows;
    assert.equal(remainingTracked.length, 1);
    assert.equal(remainingTracked[0].role, "Global");
    assert.equal(remainingTracked[0].engine_job_id, null);

    // saved_jobs cascaded cleanly on permanent job delete
    assert.equal((await pool.query("SELECT count(*)::int AS c FROM saved_jobs")).rows[0].c, 0);
  } finally {
    await pool.end();
    await adminClient.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await adminClient.end();
  }
});
