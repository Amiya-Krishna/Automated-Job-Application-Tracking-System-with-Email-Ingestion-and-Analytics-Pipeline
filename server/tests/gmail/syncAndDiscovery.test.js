const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "test-secret";

const b64u = (str) => Buffer.from(str, "utf8").toString("base64url");

const { extractFromGmailMessage, resolveFinalJobUrl, unwrapTrackingUrlSync } = require("../../services/emailOpportunityExtractor");
const { classifyEmail, EMAIL_CATEGORIES } = require("../../services/emailRelevance");

test("Tracking URL unwrapper and bounded SSRF-safe redirect resolver", async () => {
  // 1. Synchronous unwrapping of LinkedIn / Indeed / Google wrappers & tracking params
  assert.equal(
    unwrapTrackingUrlSync("https://www.google.com/url?q=https://boards.greenhouse.io/acme/jobs/12345?utm_source=email"),
    "https://boards.greenhouse.io/acme/jobs/12345",
  );
  assert.equal(
    unwrapTrackingUrlSync("https://www.linkedin.com/comm/jobs/view/3912345678/?trackingId=abc&trk=eml"),
    "https://www.linkedin.com/jobs/view/3912345678/",
  );
  assert.equal(
    unwrapTrackingUrlSync("https://www.indeed.com/rc/clk?jk=abcdef12345678&utm_medium=email"),
    "https://www.indeed.com/viewjob?jk=abcdef12345678",
  );

  // 2. Bounded redirect hop resolver follows 3xx cleanly and rejects SSRF targets
  let hop = 0;
  const resolved = await resolveFinalJobUrl("https://click.sendgrid.net/track/abc", {
    resolveRedirects: true,
    fetchImpl: async () => {
      hop += 1;
      if (hop === 1) return { status: 302, headers: { get: () => "https://jobs.lever.co/stripe/role-99?utm_source=sendgrid" } };
      return { status: 200, headers: { get: () => null } };
    },
  });
  assert.equal(resolved.applyUrlStatus, "RESOLVED");
  assert.equal(resolved.applyUrl, "https://jobs.lever.co/stripe/role-99");

  // 3. Private / SSRF redirect target is refused without making requests
  const unsafe = await resolveFinalJobUrl("http://169.254.169.254/latest/meta-data", { resolveRedirects: true });
  assert.equal(unsafe.applyUrl, null);
  assert.equal(unsafe.applyUrlStatus, "UNAVAILABLE");
});

test("MIME HTML, plain-text, forwarded email, multi-job newsletter, missing URL & non-skill filtering", async () => {
  // Multi-job HTML digest in Promotions category (LinkedIn + Unstop style)
  const htmlDigest = `
    <div>
      <p>Top jobs matching your profile</p>
      <table>
        <tr><td><a href="https://www.linkedin.com/comm/jobs/view/99001122/?utm_campaign=digest">Backend Engineer Intern at Razorpay</a></td><td>Remote · ₹30,000/month</td></tr>
        <tr><td><a href="https://unstop.com/internships/frontend-intern-postman-445566">Frontend Intern at Postman</a></td><td>Bengaluru · Hybrid · ₹40,000/month · Skills: React.js, TypeScript</td></tr>
      </table>
      <a href="https://linkedin.com/unsubscribe">Unsubscribe</a>
    </div>
  `;
  const msgMulti = {
    id: "m-multi",
    threadId: "t-multi",
    subject: "2 new jobs for you: Software Engineer",
    from: "LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>",
    date: "2026-12-05T09:00:00Z",
    labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
    payload: {
      mimeType: "multipart/alternative",
      headers: [{ name: "Subject", value: "2 new jobs for you: Software Engineer" }],
      parts: [
        { mimeType: "text/html", body: { data: b64u(htmlDigest) } },
      ],
    },
  };
  const clsMulti = classifyEmail(msgMulti);
  assert.equal(clsMulti.category, EMAIL_CATEGORIES.JOB_DIGEST_OR_RECOMMENDATION);
  const extMulti = await extractFromGmailMessage(msgMulti, clsMulti, { userId: 7 });
  assert.equal(extMulti.opportunities.length, 2);
  assert.equal(extMulti.opportunities[0].company, "Razorpay");
  assert.equal(extMulti.opportunities[0].applyUrl, "https://www.linkedin.com/jobs/view/99001122/");
  assert.equal(extMulti.opportunities[1].company, "Postman");
  assert.equal(extMulti.opportunities[1].skills.includes("React"), true);

  // Unknown domain university placement cell / plain text with NO external URL + forwarded envelope
  const plainPlacement = [
    "---------- Forwarded message ---------",
    "From: Campus Placement Cell <tpo@university.ac.in>",
    "Subject: Internship Opportunity: Data Analyst Intern at FinEdge Systems",
    "",
    "Role: Data Analyst Intern at FinEdge Systems",
    "Location: Work from home",
    "Stipend: ₹18,000/month",
    "Skills required: Python, SQL",
    "Perks: Certificate provided, Letter of recommendation",
    "Apply by: 25 Dec 2026",
  ].join("\n");
  const msgFwd = {
    id: "m-fwd",
    threadId: "t-fwd",
    subject: "Fwd: Internship Opportunity: Data Analyst Intern at FinEdge Systems",
    from: "classmate@university.ac.in",
    date: "2026-12-04T12:00:00Z",
    snippet: plainPlacement.slice(0, 120),
    payload: {
      mimeType: "text/plain",
      headers: [{ name: "Subject", value: "Fwd: Internship Opportunity: Data Analyst Intern at FinEdge Systems" }],
      body: { data: b64u(plainPlacement) },
    },
  };
  const clsFwd = classifyEmail({ ...msgFwd, bodyText: plainPlacement });
  assert.equal(clsFwd.category, EMAIL_CATEGORIES.NEW_JOB_OPPORTUNITY);
  const extFwd = await extractFromGmailMessage(msgFwd, clsFwd, { userId: 7 });
  assert.equal(extFwd.opportunities.length, 1);
  assert.equal(extFwd.opportunities[0].applyUrl, null);
  assert.equal(extFwd.opportunities[0].applyUrlStatus, "UNAVAILABLE");
  assert.ok(extFwd.opportunities[0].skills.includes("Python"));
  assert.ok(extFwd.opportunities[0].skills.includes("SQL"));
  assert.equal(extFwd.opportunities[0].skills.includes("Certificate provided"), false);
  assert.equal(extFwd.opportunities[0].skills.includes("Work from home"), false);
});

// Full router & sync service integration tests with pagination, 429 retry, partial fail, idempotency, empty state, and user isolation
test("Full /api/gmail/sync pagination, 429 retry, partial failures, cross-source dedup, dismiss persistence, and user isolation", async () => {
  const stub = (rel, exports) => {
    const id = require.resolve(path.join("..", "..", rel));
    require.cache[id] = { id, filename: id, loaded: true, exports };
  };

  // Clear cached modules so stubs take effect cleanly
  for (const mod of ["../../services/gmailSyncService", "../../routes/gmailRoutes"]) {
    try { delete require.cache[require.resolve(mod)]; } catch {}
  }

  const users = new Map([
    [1, { id: 1, role: "user", status: "ACTIVE", gmailRefreshToken: "rt-u1", gmailLastSyncAt: null }],
    [2, { id: 2, role: "user", status: "ACTIVE", gmailRefreshToken: "rt-u2", gmailLastSyncAt: null }],
    [3, { id: 3, role: "user", status: "ACTIVE", gmailRefreshToken: null }],
  ]);

  let opps = [];
  let oppSeq = 0;
  let processed = [];
  let savedJobs = [];
  let tracked = [];
  let jobs = [];

  const dbStub = {
    user: {
      findUnique: async ({ where }) => users.get(Number(where.id)) || null,
      update: async ({ where, data }) => {
        const u = users.get(Number(where.id));
        if (u) Object.assign(u, data);
        return u;
      },
    },
    trackedJob: {
      findMany: async ({ where } = {}) => tracked.filter((t) => (!where?.userId || t.userId === where.userId)),
      findFirst: async ({ where } = {}) => tracked.find((t) => t.userId === where.userId && (!where.engineJobId || String(t.engineJobId) === String(where.engineJobId))) || null,
      create: async ({ data }) => { const r = { id: tracked.length + 1, ...data }; tracked.push(r); return r; },
      update: async ({ where, data }) => { const r = tracked.find((t) => t.id === where.id); Object.assign(r, data); return r; },
    },
    jobs: {
      findMany: async () => jobs,
    },
    savedJob: {
      upsert: async ({ create }) => { savedJobs.push(create); return create; },
    },
    gmailOpportunity: {
      findMany: async ({ where } = {}) =>
        opps.filter((o) => {
          if (where?.userId && o.userId !== Number(where.userId)) return false;
          if (where?.status?.not && o.status === where.status.not) return false;
          return true;
        }),
      findFirst: async ({ where } = {}) => opps.find((o) => o.id === Number(where.id) && o.userId === Number(where.userId)) || null,
      create: async ({ data }) => { const r = { id: ++oppSeq, createdAt: new Date(), updatedAt: new Date(), ...data }; opps.push(r); return r; },
      update: async ({ where, data }) => { const r = opps.find((o) => o.id === Number(where.id)); if (r) Object.assign(r, data); return r; },
    },
    gmailProcessedMessage: {
      findMany: async ({ where } = {}) =>
        processed.filter((p) => p.userId === Number(where.userId) && p.parseStatus === (where.parseStatus || p.parseStatus)),
      upsert: async ({ where, create, update }) => {
        const idx = processed.findIndex((p) => p.userId === where.userId_gmailMessageId.userId && p.gmailMessageId === where.userId_gmailMessageId.gmailMessageId);
        if (idx >= 0) { Object.assign(processed[idx], update); return processed[idx]; }
        const r = { id: processed.length + 1, ...create };
        processed.push(r);
        return r;
      },
    },
  };

  // Two-page mailbox + 429 on first list call + 1 failing individual message get + 1 duplicate opportunity across two emails
  const page1Ids = [{ id: "p1-unstop", threadId: "t1" }, { id: "p1-broken", threadId: "t2" }, { id: "p1-otp", threadId: "t3" }];
  const page2Ids = [{ id: "p2-recruiter", threadId: "t4" }, { id: "p2-dup", threadId: "t5" }, { id: "p2-assess", threadId: "t6" }];

  const MESSAGES = {
    "p1-unstop": {
      id: "p1-unstop",
      threadId: "t1",
      labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
      snippet: "Unstop Hiring Alert",
      payload: {
        mimeType: "text/html",
        headers: [
          { name: "Subject", value: "GTM Engineer Internship at Figcel - Unstop" },
          { name: "From", value: "Unstop Alerts <alerts@unstop.com>" },
          { name: "Date", value: "2026-12-06T08:00:00Z" },
        ],
        body: {
          data: b64u(`<p>GTM Engineer at Figcel (Work from home)</p><p>Stipend: ₹25,000/month</p><p>Skills required: JavaScript, Market Research</p><p>Perks: Certificate, Letter of recommendation</p><a href="https://unstop.com/internships/gtm-engineer-figcel-123456">Apply Now</a>`),
        },
      },
    },
    "p1-otp": {
      id: "p1-otp",
      threadId: "t3",
      labelIds: ["INBOX"],
      snippet: "Your OTP is 991234",
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "Subject", value: "Your OTP is 991234" },
          { name: "From", value: "Bank <alerts@bank.example.com>" },
          { name: "Date", value: "2026-12-06T07:00:00Z" },
        ],
        body: { data: b64u("One time verification code 991234") },
      },
    },
    "p2-recruiter": {
      id: "p2-recruiter",
      threadId: "t4",
      labelIds: ["INBOX"],
      snippet: "Direct outreach from StealthAI",
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "Subject", value: "Hiring Software Engineer at StealthAI" },
          { name: "From", value: "Maya <maya@stealthai-labs.io>" },
          { name: "Date", value: "2026-12-05T14:00:00Z" },
        ],
        body: { data: b64u("We are hiring a Software Engineer at StealthAI (Remote).\nSkills: Python, FastAPI\nApply here: https://stealthai-labs.io/careers/swe-1") },
      },
    },
    // Duplicate pointing to SAME canonical Unstop URL across a second alert email
    "p2-dup": {
      id: "p2-dup",
      threadId: "t5",
      labelIds: ["INBOX"],
      snippet: "Reminder: GTM Engineer at Figcel",
      payload: {
        mimeType: "text/html",
        headers: [
          { name: "Subject", value: "New internship opportunity: GTM Engineer at Figcel" },
          { name: "From", value: "Careers Digest <digest@startupdigest.com>" },
          { name: "Date", value: "2026-12-06T09:00:00Z" },
        ],
        body: {
          data: b64u(`<p>GTM Engineer at Figcel</p><a href="https://unstop.com/internships/gtm-engineer-figcel-123456?utm_source=digest">View Job</a>`),
        },
      },
    },
    "p2-assess": {
      id: "p2-assess",
      threadId: "t6",
      labelIds: ["INBOX"],
      snippet: "Complete your coding challenge",
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "Subject", value: "Online assessment for Backend Engineer at Stripe" },
          { name: "From", value: "HackerRank <noreply@hackerrank.com>" },
          { name: "Date", value: "2026-12-05T10:00:00Z" },
        ],
        body: { data: b64u("Please complete your online assessment at https://www.hackerrank.com/test/abc within 5 days.") },
      },
    },
  };

  let activeUser = 1;
  let rateLimitOnce = true;

  const gmailApi = {
    users: {
      messages: {
        list: async ({ pageToken }) => {
          if (activeUser === 2) return { data: { messages: [] } }; // User 2 has empty 30d window
          if (rateLimitOnce) {
            rateLimitOnce = false;
            const e = new Error("Rate Limit Exceeded");
            e.code = 429;
            throw e;
          }
          if (!pageToken) return { data: { messages: page1Ids, nextPageToken: "tok-p2" } };
          return { data: { messages: page2Ids } };
        },
        get: async ({ id }) => {
          if (id === "p1-broken") throw new Error("Temporary network glitch");
          return { data: MESSAGES[id] };
        },
      },
    },
  };

  stub("lib/prisma", dbStub);
  stub("config/google", { getOAuthClient: () => ({ setCredentials() {} }), GMAIL_SCOPES: [] });
  stub("services/ingestionService", {
    ingestJob: async (p) => {
      const id = jobs.length + 500;
      jobs.push({ id, ...p });
      return { status: "new", jobId: id };
    },
  });
  const googleId = require.resolve("googleapis");
  require.cache[googleId] = { id: googleId, filename: googleId, loaded: true, exports: { google: { gmail: () => gmailApi } } };

  const express = require("express");
  const app = express();
  app.use(express.json());
  app.use("/api/gmail", require("../../routes/gmailRoutes"));

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const tok1 = jwt.sign({ id: 1, role: "user", typ: "access" }, "test-secret");
    const tok2 = jwt.sign({ id: 2, role: "user", typ: "access" }, "test-secret");

    // 1. User 1 syncs across 2 paginated pages with 429 backoff + partial error recovery + dedup
    const r1 = await fetch(`${base}/api/gmail/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", token: tok1 },
      body: JSON.stringify({ days: 30 }),
    });
    assert.equal(r1.status, 200);
    const body1 = await r1.json();
    assert.equal(body1.status, "PARTIAL_SUCCESS");
    assert.equal(body1.stats.pagesFetched, 2);
    assert.equal(body1.stats.emailsScanned, 6);
    assert.equal(body1.stats.failedToParseCount, 1);
    assert.equal(body1.stats.newOpportunitiesCount, 2, "Figcel dup collapsed across emails");
    assert.equal(body1.stats.duplicatesSkipped, 1);
    assert.equal(body1.stats.applicationUpdatesCount, 1);
    assert.equal(body1.opportunities[0].skills.includes("Certificate"), false);
    assert.equal(body1.applicationUpdates[0].status, "Assessment");

    // Provenance from both duplicate sources preserved on Figcel opportunity
    const figcelOpp = body1.opportunities.find((o) => o.company === "Figcel");
    assert.ok(figcelOpp);
    assert.equal(figcelOpp.provenance.length, 2);

    // 2. Save opportunity -> creates private job & bookmark
    const saveRes = await fetch(`${base}/api/gmail/opportunities/${figcelOpp.id}/save`, {
      method: "POST",
      headers: { token: tok1 },
    });
    assert.equal(saveRes.status, 201);
    const saveBody = await saveRes.json();
    assert.equal(saveBody.opportunity.status, "saved");
    assert.equal(jobs[0].visibility, "PRIVATE");
    assert.equal(jobs[0].ownerUserId, 1);

    // 3. Dismiss second opportunity and re-sync -> idempotent, never resurfaces dismissed item!
    const stealthOpp = body1.opportunities.find((o) => o.company === "StealthAI");
    const disRes = await fetch(`${base}/api/gmail/opportunities/${stealthOpp.id}/dismiss`, {
      method: "POST",
      headers: { token: tok1 },
    });
    assert.equal(disRes.status, 200);

    const r1Again = await fetch(`${base}/api/gmail/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", token: tok1 },
      body: JSON.stringify({ days: 30 }),
    });
    assert.equal(r1Again.status, 200);
    const bodyAgain = await r1Again.json();
    assert.equal(bodyAgain.opportunities.some((o) => o.company === "StealthAI"), false);
    assert.equal(bodyAgain.stats.newOpportunitiesCount, 0);

    // 4. User 2 IDOR isolation: cannot inspect or mutate User 1's opportunity + empty mailbox state works
    const idorGet = await fetch(`${base}/api/gmail/opportunities/${figcelOpp.id}`, {
      headers: { token: tok2 },
    });
    assert.equal(idorGet.status, 404);

    activeUser = 2;
    const r2 = await fetch(`${base}/api/gmail/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", token: tok2 },
      body: JSON.stringify({ days: 30 }),
    });
    assert.equal(r2.status, 200);
    const body2 = await r2.json();
    assert.equal(body2.status, "EMPTY_MAILBOX_WINDOW");
    assert.equal(body2.opportunities.length, 0);
  } finally {
    server.close();
  }
});
