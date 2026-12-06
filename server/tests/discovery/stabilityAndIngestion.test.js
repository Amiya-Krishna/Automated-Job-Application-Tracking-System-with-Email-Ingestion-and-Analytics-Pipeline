const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { parseSafeDate } = require("../../services/textUtils");
const {
  buildPoolSafeDatabaseUrl,
  isTransientDbError,
  sanitizeDbError,
  withDbRetry,
  checkDatabaseHealth,
} = require("../../lib/prisma");
const { redactSecrets } = require("../../utils/structuredLog");
const {
  BlockedError,
  ScrapeTimeoutError,
  detectBotBlock,
  classifyScrapeError,
  assertNotBlocked,
  gotoWithStrategy,
} = require("../../services/jobBoards/browserUtils");
const { createJobBoardAdapter } = require("../../adapters/createJobBoardAdapter");
const { makeScraper } = require("../../services/jobBoards/scrapePlatform");
const { scrapeIndeed, scrapeLinkedIn } = require("../../services/scraper");
const {
  runDiscovery,
  computeAggregateRunStatus,
} = require("../../services/jobDiscovery");
const { purgeExpiredDeletedJobs } = require("../../services/deletedJobCleanupService");

// ---------------------------------------------------------------------------
// ISSUE 1: PostgreSQL posted_at normalization & raw SQL casting
// ---------------------------------------------------------------------------
test("Issue 1: parseSafeDate normalizes valid dates and rejects malformed/relative strings", () => {
  const iso = parseSafeDate("2026-12-06T10:30:00Z");
  assert.ok(iso instanceof Date);
  assert.equal(iso.toISOString(), "2026-12-06T10:30:00.000Z");

  const ymd = parseSafeDate("2026-12-01");
  assert.ok(ymd instanceof Date);
  assert.equal(ymd.toISOString().slice(0, 10), "2026-12-01");

  const human = parseSafeDate("Dec 6, 2026");
  assert.ok(human instanceof Date);

  const fromDate = parseSafeDate(new Date("2026-11-15T00:00:00Z"));
  assert.ok(fromDate instanceof Date);

  for (const bad of [
    null,
    undefined,
    "",
    "   ",
    new Date("invalid"),
    "2 days ago",
    "Posted today",
    "not-a-date",
    "2026-02-31",
    "2026-13-01",
    "test 1",
    "123",
    Number.NaN,
    {},
  ]) {
    assert.equal(parseSafeDate(bad), null, `expected null for ${String(bad)}`);
  }
});

test("Issue 1: ingestJob and findDuplicate cast posted_at as timestamptz and sanitize malformed dates", async () => {
  const captured = [];
  const prismaPath = require.resolve("../../lib/prisma");
  const queuePath = require.resolve("../../queue");
  const sysPath = require.resolve("../../services/systemActivityService");

  const saved = {
    prisma: require.cache[prismaPath],
    queue: require.cache[queuePath],
    sys: require.cache[sysPath],
  };

  const fakePrisma = {
    withDbRetry: async (fn) => fn(0),
    query: async (sql, params = []) => {
      captured.push({ sql, params });
      if (/FROM job_sources/i.test(sql)) {
        return { rows: [{ id: 1, scope: "global", name: "naukri" }] };
      }
      if (/INSERT INTO companies/i.test(sql)) {
        return { rows: [{ id: 7 }] };
      }
      if (/INSERT INTO jobs/i.test(sql)) {
        return { rows: [{ id: 99n }] };
      }
      return { rows: [] };
    },
  };

  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };
  require.cache[queuePath] = { id: queuePath, filename: queuePath, loaded: true, exports: { matchQueue: null, isQueueReady: () => false } };
  require.cache[sysPath] = { id: sysPath, filename: sysPath, loaded: true, exports: { logSystemActivity: async () => null } };

  for (const mod of ["../../services/dedupService", "../../services/ingestionService"]) {
    delete require.cache[require.resolve(mod)];
  }

  try {
    const { ingestJob } = require("../../services/ingestionService");

    // 1. Valid ISO string -> converted to Date + ::timestamptz cast
    await ingestJob({
      title: "Backend Engineer",
      company: "Acme",
      description: "Node and PostgreSQL services at scale.",
      sourceName: "naukri",
      sourceUrl: "https://www.naukri.com/job-listings-1",
      externalJobId: "1",
      postedAt: "2026-12-01T00:00:00Z",
      createdByRole: "ADMIN",
    });

    const insertValid = captured.find((c) => /INSERT INTO jobs/i.test(c.sql));
    assert.ok(insertValid.sql.includes("$10::timestamptz"));
    assert.ok(insertValid.params[9] instanceof Date);

    // 2. Malformed postedAt string -> safely passed as null (never raw text or Invalid Date)
    captured.length = 0;
    await ingestJob({
      title: "Frontend Engineer",
      company: "Acme",
      description: "React and CSS systems at scale.",
      sourceName: "naukri",
      sourceUrl: "https://www.naukri.com/job-listings-2",
      externalJobId: "2",
      postedAt: "2 days ago",
      createdByRole: "ADMIN",
    });

    const dedupCall = captured.find((c) => /FROM jobs\s+WHERE company_id = \$1/i.test(c.sql));
    assert.equal(dedupCall.params[1], null);
    const insertMalformed = captured.find((c) => /INSERT INTO jobs/i.test(c.sql));
    assert.equal(insertMalformed.params[9], null);
  } finally {
    require.cache[prismaPath] = saved.prisma;
    require.cache[queuePath] = saved.queue;
    require.cache[sysPath] = saved.sys;
    for (const mod of ["../../services/dedupService", "../../services/ingestionService"]) {
      delete require.cache[require.resolve(mod)];
    }
  }
});

// ---------------------------------------------------------------------------
// ISSUE 2: Neon pool URL tuning, secret redaction, transient retries & health
// ---------------------------------------------------------------------------
test("Issue 2: buildPoolSafeDatabaseUrl adds Neon pooler defaults without mutating explicit overrides", () => {
  const neonPoolUrl =
    "postgresql://user:supersecret@ep-wild-bird-azgz3nru-pooler.c-3.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
  const tuned = new URL(buildPoolSafeDatabaseUrl(neonPoolUrl, {}));
  assert.equal(tuned.searchParams.get("pgbouncer"), "true");
  assert.equal(tuned.searchParams.get("connection_limit"), "5");
  assert.equal(tuned.searchParams.get("pool_timeout"), "20");
  assert.equal(tuned.searchParams.get("connect_timeout"), "15");
  assert.equal(tuned.searchParams.get("sslmode"), "require");

  const custom = buildPoolSafeDatabaseUrl(
    "postgresql://u:p@localhost:5432/db?connection_limit=9&pool_timeout=30",
    {},
  );
  const parsedCustom = new URL(custom);
  assert.equal(parsedCustom.searchParams.get("connection_limit"), "9");
  assert.equal(parsedCustom.searchParams.get("pool_timeout"), "30");
  assert.equal(parsedCustom.searchParams.get("pgbouncer"), null);
});

test("Issue 2: secret redaction & transient DB retry handle Neon 10054/P1001/P2028 safely", async () => {
  const leaked = "Can't reach postgresql://neondb_owner:mySecretPass123@ep-test.neon.tech/neondb?sslmode=require";
  const sanitized = redactSecrets(leaked);
  assert.ok(!sanitized.includes("mySecretPass123"));
  assert.ok(sanitized.includes("postgresql://neondb_owner:***@ep-test.neon.tech"));

  assert.equal(isTransientDbError({ code: "P1001", message: "Can't reach database server" }), true);
  assert.equal(isTransientDbError({ code: "P2028", message: "Unable to start a transaction in the given time" }), true);
  assert.equal(isTransientDbError({ message: "Windows error 10054 connection reset" }), true);
  assert.equal(isTransientDbError({ code: "P2002", message: "Unique constraint failed" }), false);

  let attempts = 0;
  const val = await withDbRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error("An existing connection was forcibly closed (10054)");
        err.code = "ECONNRESET";
        throw err;
      }
      return "ok";
    },
    { maxRetries: 2, baseDelayMs: 5, log: false },
  );
  assert.equal(val, "ok");
  assert.equal(attempts, 3);

  let nonTransientAttempts = 0;
  await assert.rejects(
    () =>
      withDbRetry(
        async () => {
          nonTransientAttempts += 1;
          const err = new Error("Unique violation");
          err.code = "P2002";
          throw err;
        },
        { maxRetries: 2, baseDelayMs: 5, log: false },
      ),
    /Unique violation/,
  );
  assert.equal(nonTransientAttempts, 1);

  const badHealth = await checkDatabaseHealth(
    {
      $queryRaw: async () => {
        const e = new Error("Can't reach postgresql://user:secretpw@host/db");
        e.code = "P1001";
        throw e;
      },
    },
    { retry: false },
  );
  assert.equal(badHealth.ok, false);
  assert.equal(badHealth.code, "P1001");
  assert.ok(!badHealth.error.includes("secretpw"));
});

// ---------------------------------------------------------------------------
// ISSUE 3: Deleted-job cleanup pre-check & transient P2028 retry
// ---------------------------------------------------------------------------
test("Issue 3: purgeExpiredDeletedJobs avoids opening transactions when nothing is expired and retries transient P2028", async () => {
  let txCount = 0;
  const emptySqlDb = {
    $queryRawUnsafe: async () => [],
    $transaction: async (fn) => {
      txCount += 1;
      return fn(emptySqlDb);
    },
  };
  const emptyRes = await purgeExpiredDeletedJobs(
    { now: new Date("2026-12-06T00:00:00Z"), logger: { info() {}, error() {} } },
    emptySqlDb,
  );
  assert.equal(emptyRes.ok, true);
  assert.equal(emptyRes.deletedJobs, 0);
  assert.equal(txCount, 0, "must not open an interactive transaction when no expired rows exist");

  let txAttempts = 0;
  let capturedTxOpts = null;
  const retryDb = {
    $queryRawUnsafe: async (sql) => {
      if (/SELECT 1 FROM jobs/i.test(sql)) return [{ "?column?": 1 }];
      if (/SELECT 1 FROM tracked_jobs/i.test(sql)) return [];
      return [];
    },
    $transaction: async (fn, opts) => {
      capturedTxOpts = opts;
      txAttempts += 1;
      if (txAttempts === 1) {
        const err = new Error("Transaction API error: Unable to start a transaction in the given time.");
        err.code = "P2028";
        throw err;
      }
      return fn({
        $queryRawUnsafe: async () => [],
      });
    },
  };
  const retryRes = await purgeExpiredDeletedJobs(
    { now: new Date("2026-12-06T00:00:00Z"), logger: { info() {}, error() {} } },
    retryDb,
  );
  assert.equal(retryRes.ok, true);
  assert.equal(txAttempts, 2);
  assert.ok(capturedTxOpts.maxWait >= 10000);
  assert.ok(capturedTxOpts.timeout >= 20000);
});

// ---------------------------------------------------------------------------
// ISSUE 4: Cloudflare/bot detection, timeouts, cleanup, & empty vs error
// ---------------------------------------------------------------------------
test("Issue 4: detects Cloudflare/authwall blocks without false-positives on normal JDs", async () => {
  assert.ok(
    detectBotBlock({
      title: "Just a moment...",
      bodyText: "Indeed Additional Verification Required",
      status: 403,
    }),
  );
  assert.ok(
    detectBotBlock({
      title: "Jobs",
      bodyText: "Additional Verification Required. Please verify you are a human.",
      status: 200,
    }),
  );
  assert.ok(
    detectBotBlock({
      title: "Sign In",
      url: "https://www.linkedin.com/authwall",
      bodyText: "",
      status: 200,
    }),
  );

  // Normal job posting mentioning Cloudflare/Akamai in the description must NOT be treated as blocked.
  assert.equal(
    detectBotBlock({
      title: "Senior DevOps Engineer at Acme",
      url: "https://www.naukri.com/job-listings-devops-123",
      bodyText: "Requirements: AWS, Kubernetes, Cloudflare CDN, Akamai WAF configuration.",
      status: 200,
      hasChallengeEl: false,
    }),
    null,
  );
});

test("Issue 4: scraper propagates timeouts/blocks properly and closes pages/browsers", async () => {
  const closed = { page: false, context: false, browser: false };
  const fakePage = {
    setDefaultNavigationTimeout: () => {},
    goto: async () => {
      const e = new Error("page.goto: Timeout 30000ms exceeded.");
      e.name = "TimeoutError";
      throw e;
    },
    evaluate: async () => false,
    url: () => "about:blank",
    title: async () => "",
    waitForSelector: async () => { throw new Error("timeout"); },
    waitForLoadState: async () => {},
    close: async () => { closed.page = true; },
  };
  const fakeContext = {
    newPage: async () => fakePage,
    setDefaultNavigationTimeout: () => {},
    close: async () => { closed.context = true; },
  };

  await assert.rejects(
    () => makeScraper("internshala")("node", fakeContext, { limit: 5 }),
    (err) => err instanceof ScrapeTimeoutError && classifyScrapeError(err) === "timeout",
  );
  assert.equal(closed.page, true);

  // LinkedIn authwall / Indeed Cloudflare must throw BlockedError, never return [] silently
  const blockedIndeedPage = {
    setDefaultNavigationTimeout: () => {},
    goto: async () => ({ status: () => 200 }),
    url: () => "https://www.indeed.com/jobs?q=node",
    title: async () => "Blocked - Indeed",
    evaluate: async () => ({
      bodyText: "Additional Verification Required - Cloudflare Ray ID: 12345",
      hasChallengeEl: true,
    }),
    waitForSelector: async () => { throw new Error("no cards"); },
    close: async () => {},
  };
  await assert.rejects(
    () => scrapeIndeed("node", { newPage: async () => blockedIndeedPage }),
    (err) => err instanceof BlockedError,
  );

  const blockedLinkedInPage = {
    setDefaultNavigationTimeout: () => {},
    goto: async () => ({ status: () => 200 }),
    url: () => "https://www.linkedin.com/authwall",
    title: async () => "Sign In | LinkedIn",
    evaluate: async () => ({ bodyText: "Join LinkedIn to view more", hasChallengeEl: false }),
    waitForSelector: async () => { throw new Error("no cards"); },
    close: async () => {},
  };
  await assert.rejects(
    () => scrapeLinkedIn("node", { newPage: async () => blockedLinkedInPage }),
    (err) => err instanceof BlockedError,
  );
});

// ---------------------------------------------------------------------------
// ISSUE 5 & 6: Aggregate run status (succeeded/partial/failed/blocked) & observability
// ---------------------------------------------------------------------------
test("Issue 5 & 6: runDiscovery computes accurate aggregate status and surfaces ingestion failures", async () => {
  const updates = [];
  const fakeDb = {
    scrapeRun: {
      findUnique: async () => ({ userId: 1 }),
      update: async ({ data }) => {
        updates.push(data);
        return data;
      },
    },
  };

  // Case A (Run 13 regression): Indeed blocked, Internshala timeout, Unstop timeout,
  // Wellfound empty (0), Naukri discovered 2 jobs that ALL fail DB ingestion -> FAILED (never succeeded!)
  const adaptersA = {
    indeed: { discover: async () => ({ source: "indeed", status: "blocked", errorCategory: "blocked", message: "Cloudflare Additional Verification Required", jobs: [] }) },
    internshala: { discover: async () => ({ source: "internshala", status: "error", errorCategory: "timeout", message: "Navigation timeout", jobs: [] }) },
    unstop: { discover: async () => ({ source: "unstop", status: "error", errorCategory: "timeout", message: "Navigation timeout", jobs: [] }) },
    wellfound: { discover: async () => ({ source: "wellfound", status: "ok", errorCategory: null, message: null, jobs: [] }) },
    naukri: {
      discover: async () => ({
        source: "naukri",
        status: "ok",
        errorCategory: null,
        message: null,
        jobs: [
          { title: "Dev", company: "X", sourceUrl: "https://naukri.com/1", externalJobId: "1" },
          { title: "SRE", company: "Y", sourceUrl: "https://naukri.com/2", externalJobId: "2" },
        ],
      }),
    },
  };

  const resA = await runDiscovery(
    { scrapeRunId: 13, query: "backend", location: "Remote", sources: Object.keys(adaptersA), limit: 10, retryCount: 0 },
    {
      db: fakeDb,
      adapters: adaptersA,
      ingestFn: async () => {
        throw new Error('ERROR: column "posted_at" is of type timestamp with time zone but expression is of type text');
      },
    },
  );
  assert.equal(resA.status, "failed");
  assert.equal(resA.results.naukri.status, "error");
  assert.equal(resA.results.naukri.errorCategory, "database_error");
  assert.equal(resA.results.naukri.discoveredCount, 2);
  assert.equal(resA.results.naukri.importedCount, 0);
  assert.equal(resA.results.naukri.ingestFailedCount, 2);

  // Case B: Remotive succeeds with real jobs while Indeed is blocked -> PARTIAL
  const resB = await runDiscovery(
    { scrapeRunId: 14, query: "backend", location: "Remote", sources: ["remotive", "indeed"], limit: 10 },
    {
      db: fakeDb,
      adapters: {
        remotive: {
          discover: async () => ({
            source: "remotive",
            status: "ok",
            jobs: [{ title: "Node Dev", company: "Co", sourceUrl: "https://remotive.com/1", externalJobId: "r1" }],
          }),
        },
        indeed: adaptersA.indeed,
      },
      ingestFn: async () => ({ status: "new", jobId: 500 }),
    },
  );
  assert.equal(resB.status, "partial");
  assert.equal(resB.results.remotive.importedCount, 1);
  assert.equal(resB.results.indeed.errorCategory, "blocked");

  // Case C: Partial ingestion within one source (2 ok, 1 fail) -> source partial + run partial
  let callIdx = 0;
  const resC = await runDiscovery(
    { scrapeRunId: 15, query: "backend", location: "Remote", sources: ["remotive"], limit: 10 },
    {
      db: fakeDb,
      adapters: {
        remotive: {
          discover: async () => ({
            source: "remotive",
            status: "ok",
            jobs: [
              { title: "J1", company: "C1", sourceUrl: "https://remotive.com/1", externalJobId: "1" },
              { title: "J2", company: "C2", sourceUrl: "https://remotive.com/2", externalJobId: "2" },
              { title: "J3", company: "C3", sourceUrl: "https://remotive.com/3", externalJobId: "3" },
            ],
          }),
        },
      },
      ingestFn: async () => {
        callIdx += 1;
        if (callIdx === 2) throw new Error("transient failure");
        return { status: "new", jobId: callIdx };
      },
    },
  );
  assert.equal(resC.status, "partial");
  assert.equal(resC.results.remotive.status, "partial");
  assert.equal(resC.results.remotive.discoveredCount, 3);
  assert.equal(resC.results.remotive.importedCount, 2);
  assert.equal(resC.results.remotive.ingestFailedCount, 1);

  // Case D: All sources ok -> SUCCEEDED
  assert.equal(
    computeAggregateRunStatus({
      remotive: { status: "ok", discoveredCount: 4, importedCount: 2, ingestFailedCount: 0 },
      naukri: { status: "ok", discoveredCount: 2, importedCount: 2, ingestFailedCount: 0 },
    }),
    "succeeded",
  );

  // Case E: All sources blocked -> BLOCKED
  assert.equal(
    computeAggregateRunStatus({
      indeed: { status: "blocked", discoveredCount: 0, importedCount: 0, ingestFailedCount: 0 },
      linkedin: { status: "blocked", discoveredCount: 0, importedCount: 0, ingestFailedCount: 0 },
    }),
    "blocked",
  );
});
