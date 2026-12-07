// End-to-end verification of role-based job visibility (GLOBAL Admin jobs vs PRIVATE User jobs),
// separation of User vs Admin counts, Admin profile privacy (no candidate/resume data),
// User Panel personal workflows (bookmarks, notes, reminders, filters, tracking history, dashboard),
// and cross-user IDOR isolation across the REAL Express routers + services.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const Module = require("module");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { makeDb } = require("./fakePrisma");

process.env.JWT_SECRET = "test-secret-role-visibility";
process.env.NODE_ENV = "test";
BigInt.prototype.toJSON = function () { return this.toString(); };

const stub = (rel, exports) => {
  const id = require.resolve(path.join("..", "..", rel));
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === "@prisma/client" || /[\\/]generated[\\/]prisma[\\/]client(?:\.[jt]s)?$/.test(req)) {
    return { Prisma: {}, PrismaClient: class { async $disconnect() {} } };
  }
  return origLoad.call(this, req, ...rest);
};

const db = makeDb({
  user: { trackedJobs: { table: "trackedJob", fk: "userId" } },
  companies: { jobs: { table: "jobs", fk: "company_id" } },
  jobs: {
    $companies: { table: "companies", fk: "company_id" },
    $job_sources: { table: "job_sources", fk: "source_id" },
    match_scores: { table: "match_scores", fk: "job_id" },
  },
  savedJob: {
    $job: { table: "jobs", fk: "jobId" },
  },
  jobNote: {
    $job: { table: "jobs", fk: "jobId" },
    $trackedJob: { table: "trackedJob", fk: "trackedJobId" },
  },
  jobReminder: {
    $job: { table: "jobs", fk: "jobId" },
    $trackedJob: { table: "trackedJob", fk: "trackedJobId" },
  },
  applicationHistory: {
    $trackedJob: { table: "trackedJob", fk: "trackedJobId" },
  },
});

const ADMIN_ID = 1;
const USER_A = 2;
const USER_B = 3;
const pwHash = bcrypt.hashSync("Secret123!", 4);

db.seed("user", [
  { id: ADMIN_ID, name: "Root Admin", email: "admin@tracktrail.test", password: pwHash, role: "admin", status: "ACTIVE", tokenVersion: 0, createdAt: new Date("2026-01-01T00:00:00Z") },
  { id: USER_A, name: "User Alpha", email: "alpha@tracktrail.test", password: pwHash, role: "user", status: "ACTIVE", tokenVersion: 0, createdAt: new Date("2026-02-01T00:00:00Z") },
  { id: USER_B, name: "User Beta", email: "beta@tracktrail.test", password: pwHash, role: "user", status: "ACTIVE", tokenVersion: 0, createdAt: new Date("2026-02-05T00:00:00Z") },
]);

db.seed("job_sources", [
  { name: "manual", scope: "private", base_url: null },
  { name: "gmail", scope: "private", base_url: null },
  { name: "extension", scope: "private", base_url: null },
  { name: "linkedin", scope: "global", base_url: "https://linkedin.example" },
  { name: "remotive", scope: "global", base_url: "https://remotive.example" },
]);

db.seed("companies", []);
db.seed("jobs", []);
db.seed("trackedJob", []);
db.seed("user_profile", []);
db.seed("match_scores", []);
db.seed("applications", []);
db.seed("scrapeRun", []);
db.seed("savedJob", []);
db.seed("jobNote", []);
db.seed("jobReminder", []);
db.seed("applicationHistory", []);
db.seed("savedJobFilter", []);
db.seed("systemActivity", []);
db.seed("notification", []);
db.seed("pushDevice", []);
db.seed("notificationPreference", []);
db.seed("loginSession", []);

// Minimal Postgres query emulator tailored to real ingestionService + dedupService SQL
const fakeQuery = async (sql, params = []) => {
  const s = sql.replace(/\s+/g, " ").trim();

  if (/^SELECT id, scope, name FROM job_sources WHERE name = \$1/i.test(s)) {
    const row = db.T.job_sources.find((x) => x.name === params[0]);
    return { rows: row ? [row] : [] };
  }

  if (/^INSERT INTO companies/i.test(s)) {
    let c = db.T.companies.find((x) => x.normalized_name === params[1]);
    if (!c) {
      c = await db.model("companies").create({ data: { name: params[0], normalized_name: params[1] } });
    }
    return { rows: [{ id: c.id }] };
  }

  if (/^SELECT id FROM jobs WHERE content_hash = \$1/i.test(s)) {
    const [hash, owner] = params;
    const rows = db.T.jobs.filter((j) => {
      if (j.content_hash !== hash) return false;
      if (owner != null) {
        return (j.visibility === "GLOBAL" && j.owner_user_id == null) || Number(j.owner_user_id) === Number(owner);
      }
      return j.visibility === "GLOBAL" && j.owner_user_id == null;
    });
    return { rows: rows.slice(0, 1).map((r) => ({ id: r.id })) };
  }

  if (/^SELECT id, normalized_title, description FROM jobs WHERE company_id = \$1/i.test(s)) {
    const [companyId, , , owner] = params;
    const rows = db.T.jobs.filter((j) => {
      if (Number(j.company_id) !== Number(companyId)) return false;
      if (!String(j.description || "").trim()) return false;
      if (owner != null) {
        return (j.visibility === "GLOBAL" && j.owner_user_id == null) || Number(j.owner_user_id) === Number(owner);
      }
      return j.visibility === "GLOBAL" && j.owner_user_id == null;
    });
    return { rows: rows.map((j) => ({ id: j.id, normalized_title: j.normalized_title, description: j.description })) };
  }

  if (/^INSERT INTO jobs/i.test(s)) {
    const isDup = /'duplicate'/.test(s);
    const data = isDup
      ? {
          company_id: params[0],
          title: params[1],
          normalized_title: params[2],
          description: params[3],
          location: params[4],
          remote_type: params[5],
          source_id: params[6],
          source_url: params[7],
          external_job_id: params[8],
          canonical_job_id: params[9],
          status: "duplicate",
          posted_at: params[10],
          content_hash: params[11],
          salary_text: params[12],
          skills: params[13] || [],
          owner_user_id: params[14],
          created_by_user_id: params[15],
          created_by_role: params[16],
          visibility: params[17],
          source_type: params[18],
          platform: params[19],
          experience_level: params[20],
          job_type: params[21],
          scraped_at: new Date(),
        }
      : {
          company_id: params[0],
          title: params[1],
          normalized_title: params[2],
          description: params[3],
          location: params[4],
          remote_type: params[5],
          source_id: params[6],
          source_url: params[7],
          external_job_id: params[8],
          status: "new",
          posted_at: params[9],
          content_hash: params[10],
          salary_text: params[11],
          skills: params[12] || [],
          owner_user_id: params[13],
          created_by_user_id: params[14],
          created_by_role: params[15],
          visibility: params[16],
          source_type: params[17],
          platform: params[18],
          experience_level: params[19],
          job_type: params[20],
          scraped_at: new Date(),
        };

    // Respect conflict target on (owner_user_id, source_id, external_job_id) or (source_id, external_job_id)
    if (data.external_job_id) {
      const conflict = db.T.jobs.find((j) =>
        j.external_job_id === data.external_job_id &&
        Number(j.source_id) === Number(data.source_id) &&
        (data.owner_user_id == null ? j.owner_user_id == null : Number(j.owner_user_id) === Number(data.owner_user_id)),
      );
      if (conflict) {
        if (!isDup) {
          conflict.scraped_at = new Date();
          return { rows: [{ id: conflict.id }] };
        }
        return { rows: [] };
      }
    }

    const row = await db.model("jobs").create({ data });
    return { rows: [{ id: row.id }] };
  }

  if (/^UPDATE jobs SET canonical_job_id = \$1 WHERE id = \$1/i.test(s)) {
    const row = db.T.jobs.find((j) => Number(j.id) === Number(params[0]));
    if (row) row.canonical_job_id = params[0];
    return { rows: [] };
  }

  if (/^SELECT \* FROM jobs WHERE id = \$1/i.test(s)) {
    const row = db.T.jobs.find((j) => Number(j.id) === Number(params[0]));
    return { rows: row ? [row] : [] };
  }

  if (/^SELECT up\.\* FROM user_profile/i.test(s)) {
    return { rows: [] };
  }

  if (/^SELECT .* FROM tracked_jobs/i.test(s)) {
    return { rows: [] };
  }

  return { rows: [] };
};

const normalizeBigInts = (val) => {
  if (typeof val === "bigint") return Number(val);
  if (Array.isArray(val)) return val.map(normalizeBigInts);
  if (val && typeof val === "object" && !(val instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = normalizeBigInts(v);
    return out;
  }
  return val;
};

const m = (n) => {
  const base = db.model(n);
  const wrap = {};
  for (const [fn, impl] of Object.entries(base)) {
    if (typeof impl !== "function") { wrap[fn] = impl; continue; }
    wrap[fn] = (arg) => impl(arg ? normalizeBigInts(arg) : arg);
  }
  return wrap;
};
const userModel = m("user");
const origUserCreate = userModel.create;
userModel.create = async ({ data }) =>
  origUserCreate({
    data: { role: "user", status: "ACTIVE", tokenVersion: 0, createdAt: new Date(), ...data },
  });
const origUserUpdate = userModel.update;
userModel.update = async ({ where, data }) => {
  const next = { ...data };
  if (next.tokenVersion && typeof next.tokenVersion === "object" && "increment" in next.tokenVersion) {
    const cur = db.T.user.find((u) => u.id === where.id);
    next.tokenVersion = (cur?.tokenVersion || 0) + next.tokenVersion.increment;
  }
  return origUserUpdate({ where, data: next });
};

const prisma = {
  user: userModel,
  jobs: m("jobs"),
  job_sources: m("job_sources"),
  companies: m("companies"),
  trackedJob: m("trackedJob"),
  user_profile: m("user_profile"),
  match_scores: m("match_scores"),
  applications: m("applications"),
  scrapeRun: m("scrapeRun"),
  savedJob: m("savedJob"),
  jobNote: m("jobNote"),
  jobReminder: m("jobReminder"),
  applicationHistory: m("applicationHistory"),
  savedJobFilter: m("savedJobFilter"),
  systemActivity: m("systemActivity"),
  notification: m("notification"),
  pushDevice: m("pushDevice"),
  notificationPreference: m("notificationPreference"),
  loginSession: m("loginSession"),
  userSession: m("loginSession"),
  query: fakeQuery,
  $queryRaw: async () => [{ "?column?": 1 }],
};

stub("lib/prisma", prisma);
stub("queue", {
  ingestQueue: null,
  matchQueue: null,
  applyQueue: { add: async () => ({}) },
  analyticsQueue: { add: async () => ({}) },
  isQueueReady: () => false,
});
stub("services/learningService", { updateWeightsFromOutcome: async () => {} });

const express = require("express");
const auth = require("../../middleware/authMiddleware");
const requireAdmin = require("../../middleware/requireAdmin");
const app = express();
app.use(express.json());
app.use("/api/auth", require("../../routes/authRoutes"));
app.use("/api/admin", auth, requireAdmin, require("../../routes/adminRoutes"));
app.use("/api/jobs", require("../../routes/jobRoutes"));
app.use("/api/gmail", require("../../routes/gmailRoutes"));
app.use("/api/ingest", auth, require("../../routes/ingestRoutes"));
app.use("/api/engine/jobs", auth, require("../../routes/engineJobsRoutes"));
app.use("/api/bookmarks", auth, require("../../routes/bookmarkRoutes"));
app.use("/api/notes", auth, require("../../routes/noteRoutes"));
app.use("/api/reminders", auth, require("../../routes/reminderRoutes"));
app.use("/api/filters", auth, require("../../routes/filterRoutes"));
app.use("/api/dashboard", auth, require("../../routes/dashboardRoutes"));
app.use("/api/profile", require("../../routes/profileRoutes"));
app.use("/api/resume", auth, require("../../routes/resumeRoutes").createResumeRouter({ repo: {}, provider: {} }));

let server, base;
test.before(async () => {
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const tokFor = (id, tv = 0) => jwt.sign({ id, typ: "access", tv }, process.env.JWT_SECRET);
const req = async (method, p, uid, body) => {
  const user = db.T.user.find((u) => u.id === uid);
  const headers = { "Content-Type": "application/json" };
  if (uid && user) headers.token = tokFor(uid, user.tokenVersion || 0);
  const res = await fetch(base + p, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

test("Scenario 1 & 5: Admin-created jobs (manual, admin-jobs API, email import, extension ingest) become GLOBAL and visible to User A & User B", async () => {
  // Admin creates via POST /api/admin/jobs (manual)
  const adminManual = await req("POST", "/api/admin/jobs", ADMIN_ID, {
    title: "Global Principal Architect",
    company: "CloudScale",
    location: "Remote",
    remoteType: "remote",
    experienceLevel: "Lead",
    jobType: "Full-time",
    description: "Lead core cloud architecture across global teams.",
    sourceType: "MANUAL",
  });
  assert.equal(adminManual.status, 201);
  assert.equal(adminManual.body.data.visibility, "GLOBAL");
  assert.equal(adminManual.body.data.createdByRole, "ADMIN");

  // Admin creates via POST /api/gmail/import
  const adminEmail = await req("POST", "/api/gmail/import", ADMIN_ID, {
    company: "Stripe",
    role: "Global Payments Engineer",
    description: "Email imported admin global job description.",
    messageId: "adm-mail-1",
  });
  assert.equal(adminEmail.status, 201);
  assert.equal(adminEmail.body.visibility, "GLOBAL");
  assert.equal(adminEmail.body.createdByRole, "ADMIN");

  // Admin creates via POST /api/ingest (browser extension)
  const adminExt = await req("POST", "/api/ingest", ADMIN_ID, {
    title: "Global Extension Staff Dev",
    company: "Vercel",
    description: "Browser extension captured by admin should be global.",
    sourceName: "extension",
    sourceUrl: "https://vercel.com/careers/staff-dev",
    externalJobId: "adm-ext-1",
  });
  assert.equal(adminExt.status, 201);
  assert.equal(adminExt.body.visibility, "GLOBAL");
  assert.equal(adminExt.body.createdByRole, "ADMIN");

  const aJobs = await req("GET", "/api/engine/jobs", USER_A);
  assert.equal(aJobs.status, 200, JSON.stringify(aJobs.body));
  const bJobs = await req("GET", "/api/engine/jobs", USER_B);
  assert.equal(bJobs.status, 200, JSON.stringify(bJobs.body));
  const aTitles = aJobs.body.data.map((j) => j.title);
  const bTitles = bJobs.body.data.map((j) => j.title);

  for (const expected of ["Global Principal Architect", "Global Payments Engineer", "Global Extension Staff Dev"]) {
    assert.ok(aTitles.includes(expected), `User A should see ${expected}`);
    assert.ok(bTitles.includes(expected), `User B should see ${expected}`);
  }
});

test("Scenario 2, 3, 4: User A private jobs (manual, email, extension) stay PRIVATE to User A and invisible to User B (even if User A tries spoofing GLOBAL)", async () => {
  // User A manual job (including attempted spoofing visibility='GLOBAL' & createdByRole='ADMIN')
  const aManual = await req("POST", "/api/jobs", USER_A, {
    company: "Alpha Stealth Co",
    role: "Alpha Secret Manual Role",
    status: "Interested",
    description: "Private manual role with enough text for matching.",
    visibility: "GLOBAL",
    createdByRole: "ADMIN",
  });
  assert.equal(aManual.status, 201);
  assert.equal(aManual.body.visibility, "PRIVATE");
  assert.equal(aManual.body.createdByRole, "USER");

  // User A email import
  const aEmail = await req("POST", "/api/gmail/import", USER_A, {
    company: "Alpha Email Co",
    role: "Alpha Secret Email Role",
    status: "Interview Scheduled",
    description: "Private recruiter email imported by User A.",
    messageId: "alpha-gmail-1",
  });
  assert.equal(aEmail.status, 201);
  assert.equal(aEmail.body.visibility, "PRIVATE");

  // User A extension ingest
  const aExt = await req("POST", "/api/ingest", USER_A, {
    title: "Alpha Secret Extension Role",
    company: "Alpha Ext Co",
    description: "Private extension capture by User A.",
    sourceName: "extension",
    sourceUrl: "https://alpha.example/jobs/1",
    externalJobId: "alpha-ext-1",
    visibility: "GLOBAL",
  });
  assert.equal(aExt.status, 201);
  assert.equal(aExt.body.visibility, "PRIVATE");

  // Check User A sees all three, User B sees NONE of them, Admin sees all across system
  const aListRes = await req("GET", "/api/engine/jobs", USER_A);
  const bListRes = await req("GET", "/api/engine/jobs", USER_B);
  const admListRes = await req("GET", "/api/engine/jobs", ADMIN_ID);
  assert.equal(aListRes.status, 200, JSON.stringify(aListRes.body));
  assert.equal(bListRes.status, 200, JSON.stringify(bListRes.body));
  assert.equal(admListRes.status, 200, JSON.stringify(admListRes.body));
  const aList = aListRes.body.data.map((j) => j.title);
  const bList = bListRes.body.data.map((j) => j.title);
  const admList = admListRes.body.data.map((j) => j.title);

  for (const title of ["Alpha Secret Manual Role", "Alpha Secret Email Role", "Alpha Secret Extension Role"]) {
    assert.ok(aList.includes(title), `User A must see own ${title}`);
    assert.ok(!bList.includes(title), `User B must NOT see A's ${title}`);
    assert.ok(admList.includes(title), `Admin has system visibility of ${title}`);
  }

  // User B direct IDOR check on User A's private engine job & tracked job
  const secretJob = db.T.jobs.find((j) => j.title === "Alpha Secret Extension Role");
  assert.equal((await req("GET", `/api/engine/jobs/${secretJob.id}`, USER_B)).status, 404);
  assert.equal((await req("GET", `/api/engine/jobs/${secretJob.id}`, USER_A)).status, 200);
});

test("Scenario 6: User vs Admin counts strictly exclude Admin accounts from User counts", async () => {
  const overview = await req("GET", "/api/admin/overview", ADMIN_ID);
  assert.equal(overview.status, 200);
  const d = overview.body.data;
  assert.equal(d.users, 2, "only role='user' accounts counted in users (User A + User B)");
  assert.equal(d.admins, 1, "only role='admin' accounts counted in admins");
  assert.equal(d.adminCreatedJobs, 3, "3 admin-created global jobs");
  assert.equal(d.userCreatedJobs, 3, "3 user-created private jobs");
  assert.ok(Array.isArray(d.recentUsers) && d.recentUsers.every((u) => u.role === "user"));
  assert.ok(Array.isArray(d.jobSourceDistribution) && d.jobSourceDistribution.length === 4);
  assert.ok(Array.isArray(d.userRegistrationTrends) && d.userRegistrationTrends.length === 14);

  const usersList = await req("GET", "/api/admin/users", ADMIN_ID);
  assert.equal(usersList.status, 200);
  assert.equal(usersList.body.meta.totalUsers, 2);
  assert.equal(usersList.body.meta.totalAdmins, 1);

  const onlyUsers = await req("GET", "/api/admin/users?role=user", ADMIN_ID);
  assert.equal(onlyUsers.body.data.length, 2);
  assert.ok(onlyUsers.body.data.every((u) => u.role === "user"));

  const onlyAdmins = await req("GET", "/api/admin/users?role=admin", ADMIN_ID);
  assert.equal(onlyAdmins.body.data.length, 1);
  assert.equal(onlyAdmins.body.data[0].role, "admin");
});

test("Scenario 7 & 8: Admin profile privacy & removed candidate features, plus strict User Panel isolation for bookmarks, notes, reminders, filters, and tracking history", async () => {
  // Admin cannot access candidate profile (/api/profile) or resumes (/api/resume/*)
  assert.equal((await req("GET", "/api/profile", ADMIN_ID)).status, 403);
  assert.equal((await req("POST", "/api/profile", ADMIN_ID, { resumeText: "Should be rejected" })).status, 403);
  assert.equal((await req("GET", "/api/resume", ADMIN_ID)).status, 403);

  // Admin Profile API exposes ONLY admin identity/security and rejects candidate/resume fields
  const adminProf = await req("GET", "/api/admin/profile", ADMIN_ID);
  assert.equal(adminProf.status, 200);
  assert.equal("resumeText" in adminProf.body.data, false);
  assert.equal("skills" in adminProf.body.data, false);
  assert.equal("experienceYears" in adminProf.body.data, false);

  const polluted = await req("PATCH", "/api/admin/profile", ADMIN_ID, {
    name: "Root Admin",
    resumeText: "Candidate resume leak",
  });
  assert.equal(polluted.status, 400);

  // Per-user Bookmark isolation on a shared GLOBAL job
  const globalJob = db.T.jobs.find((j) => j.visibility === "GLOBAL");
  const bmCreate = await req("POST", `/api/bookmarks/${globalJob.id}`, USER_A);
  assert.equal(bmCreate.status, 201, JSON.stringify(bmCreate.body));
  const aBmRes = await req("GET", "/api/bookmarks", USER_A);
  const bBmRes = await req("GET", "/api/bookmarks", USER_B);
  assert.equal(aBmRes.status, 200, JSON.stringify(aBmRes.body));
  assert.equal(bBmRes.status, 200, JSON.stringify(bBmRes.body));
  const aBookmarks = aBmRes.body.data;
  const bBookmarks = bBmRes.body.data;
  assert.equal(aBookmarks.length, 1);
  assert.equal(bBookmarks.length, 0, "User A bookmarking a Global job must not affect User B");

  // User B cannot bookmark User A's private job
  const privateJobA = db.T.jobs.find((j) => Number(j.owner_user_id) === USER_A);
  assert.equal((await req("POST", `/api/bookmarks/${privateJobA.id}`, USER_B)).status, 404);

  // User A tracks the Global job, updates status, creates note + reminder + filter -> User B sees NONE of them
  const trackA = await req("POST", `/api/jobs/track/${globalJob.id}`, USER_A, { status: "Interested" });
  assert.equal(trackA.status, 201);
  const trackedId = trackA.body.data.id;

  const updateA = await req("PUT", `/api/jobs/${trackedId}`, USER_A, { status: "Interview Scheduled", interviewDate: "2027-02-01" });
  assert.equal(updateA.status, 200);
  const histA = await req("GET", `/api/jobs/${trackedId}/history`, USER_A);
  assert.equal(histA.status, 200);
  assert.ok(histA.body.data.length >= 2);
  assert.equal((await req("GET", `/api/jobs/${trackedId}/history`, USER_B)).status, 404, "User B cannot read A's tracking history");

  const noteA = await req("POST", "/api/notes", USER_A, { jobId: Number(globalJob.id), category: "prep", content: "Study distributed cache" });
  assert.equal(noteA.status, 201);
  assert.equal((await req("GET", "/api/notes", USER_B)).body.data.length, 0);
  assert.equal((await req("DELETE", `/api/notes/${noteA.body.data.id}`, USER_B)).status, 404);

  const remA = await req("POST", "/api/reminders", USER_A, {
    trackedJobId: trackedId,
    title: "Follow up after system design",
    type: "follow_up",
    dueAt: "2027-02-10T10:00:00.000Z",
  });
  assert.equal(remA.status, 201);
  assert.equal((await req("GET", "/api/reminders", USER_B)).body.data.length, 0);
  assert.equal((await req("PATCH", `/api/reminders/${remA.body.data.id}`, USER_B, { completed: true })).status, 404);

  const filtA = await req("POST", "/api/filters", USER_A, { name: "Remote Lead", filters: { remoteType: "remote", experienceLevel: "Lead" } });
  assert.equal(filtA.status, 201);
  assert.equal((await req("GET", "/api/filters", USER_B)).body.data.length, 0);
  assert.equal((await req("DELETE", `/api/filters/${filtA.body.data.id}`, USER_B)).status, 404);

  // User Dashboard summary reflects personalized scoped stats
  const dashA = await req("GET", "/api/dashboard/summary", USER_A);
  const dashB = await req("GET", "/api/dashboard/summary", USER_B);
  assert.equal(dashA.status, 200);
  assert.equal(dashA.body.data.bookmarkedCount, 1);
  assert.equal(dashA.body.data.totalVisibleJobs, 6, "3 global + 3 private of A");
  assert.equal(dashB.body.data.totalVisibleJobs, 3, "only 3 global visible to B");
  assert.equal(dashB.body.data.bookmarkedCount, 0);
});

test("Scenario 9: Registration, login, and password change work for user and admin accounts", async () => {
  const reg = await req("POST", "/api/auth/register", null, {
    name: "New User C",
    email: "userc@tracktrail.test",
    password: "Password123!",
  });
  assert.equal(reg.status, 201);

  const login = await req("POST", "/api/auth/login", null, {
    email: "userc@tracktrail.test",
    password: "Password123!",
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, "user");
  const newUser = db.T.user.find((u) => u.email === "userc@tracktrail.test");

  // Overview user count increments cleanly (3 users, 1 admin)
  const overview = await req("GET", "/api/admin/overview", ADMIN_ID);
  assert.equal(overview.body.data.users, 3);
  assert.equal(overview.body.data.admins, 1);

  // Change password works and rejects wrong current password
  const wrongPw = await req("POST", "/api/auth/change-password", newUser.id, {
    currentPassword: "WrongPassword",
    newPassword: "NewPassword123!",
  });
  assert.equal(wrongPw.status, 400);

  const okPw = await req("POST", "/api/auth/change-password", newUser.id, {
    currentPassword: "Password123!",
    newPassword: "NewPassword123!",
  });
  assert.equal(okPw.status, 200);
  assert.ok(okPw.body.accessToken);
});

test("Advanced search and filtering parameters preserve role-based visibility", async () => {
  const byVisGlobal = await req("GET", "/api/engine/jobs?visibility=GLOBAL&sort=newest", USER_A);
  assert.equal(byVisGlobal.status, 200);
  assert.ok(byVisGlobal.body.data.length === 3 && byVisGlobal.body.data.every((j) => j.visibility === "GLOBAL"));

  const byVisPrivateB = await req("GET", "/api/engine/jobs?visibility=PRIVATE", USER_B);
  assert.equal(byVisPrivateB.status, 200);
  assert.equal(byVisPrivateB.body.data.length, 0, "User B has no private jobs and must never see User A's private jobs");

  const filtered = await req("GET", "/api/engine/jobs?q=Principal&location=Remote&remoteType=remote&experienceLevel=Lead&jobType=Full-time&source=MANUAL&bookmarked=true", USER_A);
  assert.equal(filtered.status, 200);
  assert.equal(filtered.body.data.length, 1);
  assert.equal(filtered.body.data[0].title, "Global Principal Architect");
});

test("Admin POST /api/jobs echoes full trimmed company and role even when longer than 255 characters", async () => {
  const longCompany = `LongCompany-${"A".repeat(260)}`;
  const longRole = `LongRole-${"B".repeat(260)}`;
  const res = await req("POST", "/api/jobs", ADMIN_ID, {
    company: `  ${longCompany}  `,
    role: `  ${longRole}  `,
    description: "Long field regression check",
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.company, longCompany);
  assert.equal(res.body.role, longRole);
  assert.equal(res.body.title, longRole);
});
