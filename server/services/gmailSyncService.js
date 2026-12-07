const { google } = require("googleapis");
const { getOAuthClient } = require("../config/google");
const prisma = require("../lib/prisma");
const { buildGmailQuery, classifyEmail, EMAIL_CATEGORIES } = require("./emailRelevance");
const {
  extractMimeContent,
  extractFromGmailMessage,
  buildOpportunityFingerprint,
} = require("./emailOpportunityExtractor");
const { normalizeJobUrl } = require("./jobUrl");
const { classifyJobInformation } = require("./jobClassifier");
const { isAdminRole } = require("./visibility");
const { parseSafeDate } = require("./textUtils");

const DEFAULT_DAYS = 30;
const DEFAULT_MAX_MESSAGES = 250;
const FETCH_BATCH_SIZE = 10;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isAuthError(err) {
  const status = err?.code || err?.status || err?.response?.status;
  const msg = String(err?.message || err?.response?.data?.error || "").toLowerCase();
  return (
    status === 401 ||
    msg.includes("invalid_grant") ||
    msg.includes("invalid_credentials") ||
    msg.includes("token has been expired or revoked")
  );
}

function isRetryableGmailError(err) {
  const status = Number(err?.code || err?.status || err?.response?.status);
  const reason = String(err?.errors?.[0]?.reason || err?.response?.data?.error?.errors?.[0]?.reason || "").toLowerCase();
  const codeStr = String(err?.code || "").toUpperCase();
  if (status === 429 || status === 500 || status === 502 || status === 503) return true;
  if (status === 403 && (reason.includes("ratelimit") || reason.includes("quota"))) return true;
  if (["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ENOTFOUND"].includes(codeStr)) return true;
  return false;
}

async function withGmailRetry(fn, { maxRetries = 3, baseDelayMs = 250, sleep = defaultSleep } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (isAuthError(err) || !isRetryableGmailError(err) || attempt >= maxRetries) {
        throw err;
      }
      const retryAfterSec = Number(err?.response?.headers?.["retry-after"]);
      const waitMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(retryAfterSec * 1000, 10000)
          : Math.min(baseDelayMs * 2 ** attempt, 5000);
      attempt += 1;
      await sleep(waitMs);
    }
  }
}

async function fetchAllGmailMessageIds(gmail, { q, maxMessages = DEFAULT_MAX_MESSAGES, pageSize = 100, retryOpts = {} }) {
  const collected = [];
  let pageToken;
  let pagesFetched = 0;
  const seenIds = new Set();

  do {
    const resp = await withGmailRetry(
      () =>
        gmail.users.messages.list({
          userId: "me",
          q,
          maxResults: Math.min(pageSize, Math.max(1, maxMessages - collected.length)),
          ...(pageToken ? { pageToken } : {}),
        }),
      retryOpts,
    );
    pagesFetched += 1;
    const msgs = resp?.data?.messages || [];
    for (const m of msgs) {
      if (m?.id && !seenIds.has(m.id)) {
        seenIds.add(m.id);
        collected.push(m);
        if (collected.length >= maxMessages) break;
      }
    }
    pageToken = collected.length < maxMessages ? resp?.data?.nextPageToken : null;
  } while (pageToken);

  return { listed: collected, pagesFetched };
}

function mergeProvenance(existingProv, newProvEntries) {
  const list = Array.isArray(existingProv) ? [...existingProv] : [];
  const seen = new Set(list.map((p) => `${p.gmailMessageId || ""}|${p.sourceName || ""}`));
  for (const entry of newProvEntries || []) {
    const key = `${entry.gmailMessageId || ""}|${entry.sourceName || ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      list.push(entry);
    }
  }
  return list.slice(0, 15);
}

function serializeOpportunity(row) {
  if (!row) return null;
  const classified = classifyJobInformation({
    title: row.title,
    company: row.company,
    location: row.location,
    remoteType: row.workArrangement,
    salaryText: row.compensation,
    jobType: row.employmentType,
    skills: row.skills,
    structuredDetails: row.structuredDetails,
    applicationDeadline: row.applicationDeadline,
  });

  return {
    id: row.id,
    fingerprint: row.fingerprint,
    gmailMessageId: row.gmailMessageId,
    gmailThreadId: row.gmailThreadId || null,
    category: row.category,
    title: row.title,
    company: row.company,
    location: row.location || null,
    workArrangement: row.workArrangement || classified.workArrangement || null,
    employmentType: row.employmentType || classified.employmentType || null,
    compensation: row.compensation || classified.compensation || null,
    skills: classified.skills,
    applicationDeadline: row.applicationDeadline ? new Date(row.applicationDeadline).toISOString() : classified.applicationDeadline,
    originalUrl: row.originalUrl || null,
    applyUrl: row.applyUrl || null,
    applyUrlStatus: row.applyUrlStatus || (row.applyUrl ? "DIRECT" : "UNAVAILABLE"),
    sourceName: row.sourceName || "Email",
    senderEmail: row.senderEmail || null,
    emailSubject: row.emailSubject || null,
    receivedAt: row.receivedAt ? new Date(row.receivedAt).toISOString() : null,
    confidence: row.confidence ?? 70,
    status: row.status || "new",
    engineJobId: row.engineJobId != null ? Number(row.engineJobId) : null,
    structuredDetails: classified.structuredDetails,
    provenance: Array.isArray(row.provenance) ? row.provenance : [],
  };
}

/**
 * Runs a full paginated Gmail scan + extraction pass (used by both `/scan` and `/sync`).
 * Isolates all extracted items to `userId`, paginates with `nextPageToken`, parses MIME
 * bodies, extracts multiple opportunities per digest/newsletter, unwraps URLs, and returns
 * rich diagnostics + counts.
 */
async function scanAndExtractGmail({
  gmail,
  userId,
  days = DEFAULT_DAYS,
  maxMessages = DEFAULT_MAX_MESSAGES,
  forceRescan = false,
  resolveRedirects = false,
  fetchImpl = globalThis.fetch,
  retryOpts = {},
}) {
  const q = buildGmailQuery({ days });
  const { listed, pagesFetched } = await fetchAllGmailMessageIds(gmail, { q, maxMessages, retryOpts });

  const stats = {
    emailsScanned: 0,
    scanned: 0,
    pagesFetched,
    relevantEmailsFound: 0,
    relevant: 0,
    newOpportunitiesCount: 0,
    totalOpportunitiesExtracted: 0,
    applicationUpdatesCount: 0,
    duplicatesSkipped: 0,
    alreadyProcessedSkipped: 0,
    failedToParseCount: 0,
    byCategory: {},
    skipped: {
      notJobRelated: 0,
      promotional: 0,
      transactional: 0,
      social: 0,
      alreadyImported: 0,
      duplicate: 0,
    },
  };

  if (!listed.length) {
    return {
      status: "EMPTY_MAILBOX_WINDOW",
      message: `No job or internship emails matched within the last ${days} days.`,
      opportunities: [],
      applicationUpdates: [],
      messages: [],
      processedMessages: [],
      stats,
    };
  }

  // Incremental skip map if already processed and !forceRescan
  const processedSet = new Set();
  if (!forceRescan && prisma.gmailProcessedMessage && typeof prisma.gmailProcessedMessage.findMany === "function") {
    const already = await prisma.gmailProcessedMessage
      .findMany({
        where: { userId: Number(userId), gmailMessageId: { in: listed.map((m) => m.id) }, parseStatus: "ok" },
        select: { gmailMessageId: true },
      })
      .catch(() => []);
    for (const row of already) processedSet.add(row.gmailMessageId);
  }

  const importedRows =
    prisma.trackedJob && typeof prisma.trackedJob.findMany === "function"
      ? await prisma.trackedJob
          .findMany({
            where: { userId: Number(userId), sourceName: "gmail", deletedAt: null, externalJobId: { in: listed.map((m) => m.id) } },
            select: { externalJobId: true },
          })
          .catch(() => [])
      : [];
  const importedTrackedIds = new Set(importedRows.map((r) => r.externalJobId).filter(Boolean));

  const toFetch = listed.filter((m) => {
    if (!forceRescan && processedSet.has(m.id)) {
      stats.alreadyProcessedSkipped += 1;
      stats.skipped.alreadyImported += 1;
      return false;
    }
    return true;
  });

  const fetchedMessages = [];
  for (let i = 0; i < toFetch.length; i += FETCH_BATCH_SIZE) {
    const chunk = await Promise.all(
      toFetch.slice(i, i + FETCH_BATCH_SIZE).map(async (m) => {
        try {
          const full = await withGmailRetry(
            () =>
              gmail.users.messages.get({
                userId: "me",
                id: m.id,
                format: "full",
              }),
            retryOpts,
          );
          const data = full?.data || {};
          const headers = {};
          for (const h of data.payload?.headers || []) {
            if (h?.name) headers[String(h.name).toLowerCase()] = h.value || "";
          }
          const mime = extractMimeContent({
            id: m.id,
            threadId: data.threadId || m.threadId,
            snippet: data.snippet || "",
            payload: data.payload || { headers: [] },
          });
          return {
            id: m.id,
            threadId: data.threadId || m.threadId || null,
            subject: mime.subject || headers.subject || "",
            from: mime.from || headers.from || "",
            date: mime.date || headers.date || "",
            snippet: data.snippet || "",
            labelIds: data.labelIds || [],
            headers,
            bodyText: mime.structuredText,
            payload: data.payload || { headers: [] },
          };
        } catch {
          stats.failedToParseCount += 1;
          return null;
        }
      }),
    );
    fetchedMessages.push(...chunk.filter(Boolean));
  }

  stats.emailsScanned = listed.length;
  stats.scanned = fetchedMessages.length + stats.alreadyProcessedSkipped;

  const extractedOpportunities = [];
  const applicationUpdates = [];
  const processedRecords = [];
  const seenAppSig = new Set();

  for (const msg of fetchedMessages) {
    try {
      const c = classifyEmail(msg);
      stats.byCategory[c.category] = (stats.byCategory[c.category] || 0) + 1;

      const safeRecAt = msg.date ? parseSafeDate(msg.date) : null;

      if (!c.relevant) {
        if (c.reject === "transactional") stats.skipped.transactional += 1;
        else if (c.reject === "social") stats.skipped.social += 1;
        else if (c.reject === "promotional" || c.reject === "digest_or_promo") stats.skipped.promotional += 1;
        else stats.skipped.notJobRelated += 1;

        processedRecords.push({
          gmailMessageId: msg.id,
          gmailThreadId: msg.threadId,
          category: c.category,
          confidence: c.confidence || 0,
          opportunitiesFound: 0,
          receivedAt: safeRecAt,
          parseStatus: "ok",
        });
        continue;
      }

      stats.relevantEmailsFound += 1;
      const extracted = await extractFromGmailMessage(msg, c, {
        userId,
        resolveRedirects,
        fetchImpl,
      });

      if (extracted.opportunities.length > 0) {
        extractedOpportunities.push(...extracted.opportunities);
      }

      if (extracted.applicationUpdate) {
        const up = extracted.applicationUpdate;
        if (importedTrackedIds.has(msg.id)) {
          stats.skipped.alreadyImported += 1;
        } else {
          const sig =
            up.company && up.role ? `${up.company.toLowerCase()}|${up.role.toLowerCase()}|${up.status}` : null;
          if (sig && seenAppSig.has(sig)) {
            stats.skipped.duplicate += 1;
          } else {
            if (sig) seenAppSig.add(sig);
            applicationUpdates.push(up);
          }
        }
      }

      processedRecords.push({
        gmailMessageId: msg.id,
        gmailThreadId: msg.threadId,
        category: c.category,
        confidence: c.confidence || 50,
        opportunitiesFound: extracted.opportunities.length,
        receivedAt: safeRecAt,
        parseStatus: "ok",
      });
    } catch {
      stats.failedToParseCount += 1;
      processedRecords.push({
        gmailMessageId: msg.id,
        gmailThreadId: msg.threadId,
        category: EMAIL_CATEGORIES.IRRELEVANT,
        confidence: 0,
        opportunitiesFound: 0,
        receivedAt: null,
        parseStatus: "failed",
      });
    }
  }

  // Deduplicate opportunities within this batch (merge provenance if same URL or role+company+location)
  const batchByFp = new Map();
  const batchByNormUrl = new Map();
  const dedupedOpps = [];

  for (const opp of extractedOpportunities) {
    stats.totalOpportunitiesExtracted += 1;
    const normUrl = opp.applyUrl ? (normalizeJobUrl(opp.applyUrl) || opp.applyUrl).toLowerCase() : null;
    const existing = batchByFp.get(opp.fingerprint) || (normUrl ? batchByNormUrl.get(normUrl) : null);
    if (existing) {
      existing.provenance = mergeProvenance(existing.provenance, opp.provenance);
      if (!existing.compensation && opp.compensation) existing.compensation = opp.compensation;
      if (!existing.applicationDeadline && opp.applicationDeadline) existing.applicationDeadline = opp.applicationDeadline;
      if ((!existing.skills || !existing.skills.length) && opp.skills?.length) existing.skills = opp.skills;
      if (!existing.applyUrl && opp.applyUrl) {
        existing.applyUrl = opp.applyUrl;
        existing.originalUrl = opp.originalUrl;
        existing.applyUrlStatus = opp.applyUrlStatus;
      }
      stats.duplicatesSkipped += 1;
      stats.skipped.duplicate += 1;
      continue;
    }
    batchByFp.set(opp.fingerprint, opp);
    if (normUrl) batchByNormUrl.set(normUrl, opp);
    dedupedOpps.push(opp);
  }

  stats.relevant = dedupedOpps.length + applicationUpdates.length;
  stats.applicationUpdatesCount = applicationUpdates.length;

  let status = "COMPLETED";
  let message = `Synced ${stats.emailsScanned} emails: found ${dedupedOpps.length} job opportunities and ${applicationUpdates.length} application updates.`;
  if (stats.failedToParseCount > 0 && dedupedOpps.length + applicationUpdates.length > 0) {
    status = "PARTIAL_SUCCESS";
    message = `Synced with ${stats.failedToParseCount} unread/unparseable email(s). Found ${dedupedOpps.length} opportunities and ${applicationUpdates.length} updates.`;
  } else if (dedupedOpps.length === 0 && applicationUpdates.length === 0) {
    status = "NO_OPPORTUNITIES_FOUND";
    message = `Scanned ${stats.emailsScanned} emails from the last ${days} days — no new job opportunities or application updates were found.`;
  }

  return {
    status,
    message,
    opportunities: dedupedOpps,
    applicationUpdates,
    messages: applicationUpdates, // legacy array compatibility for UI expecting scan.messages
    processedMessages: processedRecords,
    stats,
  };
}

/**
 * Full stateful Gmail Sync for a connected user: runs paginated extraction, persists
 * deduplicated per-user `GmailOpportunity` + `GmailProcessedMessage` rows, preserves
 * dismissed status, and updates user sync metadata.
 */
async function syncGmailForUser(userId, options = {}) {
  const user = await prisma.user.findUnique({ where: { id: Number(userId) } });
  if (!user?.gmailRefreshToken) {
    const err = new Error("Gmail is not connected");
    err.status = 400;
    err.code = "GMAIL_NOT_CONNECTED";
    throw err;
  }

  let gmail = options.gmail;
  if (!gmail) {
    const oauth2Client = getOAuthClient();
    oauth2Client.setCredentials({ refresh_token: user.gmailRefreshToken });
    gmail = google.gmail({ version: "v1", auth: oauth2Client });
  }

  const days = Math.min(Math.max(Number(options.days) || DEFAULT_DAYS, 1), 365);
  const maxMessages = Math.min(Math.max(Number(options.maxMessages) || DEFAULT_MAX_MESSAGES, 1), 500);

  let scanResult;
  try {
    scanResult = await scanAndExtractGmail({
      gmail,
      userId: Number(userId),
      days,
      maxMessages,
      forceRescan: Boolean(options.forceRescan),
      resolveRedirects: Boolean(options.resolveRedirects),
      fetchImpl: options.fetchImpl,
      retryOpts: options.retryOpts,
    });
  } catch (err) {
    const authFail = isAuthError(err);
    const rateLimited = isRetryableGmailError(err);
    const syncStatus = authFail ? "AUTH_ERROR" : rateLimited ? "RATE_LIMITED" : "SYNC_ERROR";
    if (!authFail && !rateLimited) {
      console.error("[gmailSyncService] scan error:", err?.stack || err?.message || err);
    }
    if (prisma.user && typeof prisma.user.update === "function") {
      await prisma.user
        .update({
          where: { id: Number(userId) },
          data: {
            gmailLastSyncAt: new Date(),
            gmailLastSyncStatus: syncStatus,
          },
        })
        .catch(() => {});
    }
    const wrapped = new Error(
      authFail
        ? "Gmail authorization expired or was revoked. Please reconnect your Gmail account."
        : rateLimited
          ? "Gmail API rate limit reached. Please retry in a few moments."
          : err.message || "Gmail sync failed",
    );
    wrapped.status = authFail ? 401 : rateLimited ? 429 : 500;
    wrapped.code = syncStatus;
    throw wrapped;
  }

  // Check existing user opportunities to deduplicate across syncs & preserve dismissed items
  let newPersistedCount = 0;
  let duplicatesInDbCount = 0;

  if (prisma.gmailOpportunity && typeof prisma.gmailOpportunity.findMany === "function") {
    const existingRows = await prisma.gmailOpportunity
      .findMany({
        where: { userId: Number(userId) },
      })
      .catch(() => []);

    const byFp = new Map(existingRows.map((r) => [r.fingerprint, r]));
    const byNormUrl = new Map();
    for (const r of existingRows) {
      const nu = r.applyUrl ? (normalizeJobUrl(r.applyUrl) || r.applyUrl).toLowerCase() : null;
      if (nu) byNormUrl.set(nu, r);
    }

    // Check existing private/saved jobs in main `jobs` table for cross-source dedup provenance
    const existingCatalogJobs =
      prisma.jobs && typeof prisma.jobs.findMany === "function"
        ? await prisma.jobs
            .findMany({
              where: {
                deleted_at: null,
                OR: [{ visibility: "GLOBAL", owner_user_id: null }, { owner_user_id: Number(userId) }],
              },
              select: { id: true, title: true, source_url: true, companies: { select: { name: true } } },
              take: 500,
            })
            .catch(() => [])
        : [];
    const catalogByUrl = new Map();
    for (const j of existingCatalogJobs) {
      if (j.source_url && !j.source_url.startsWith("internal://")) {
        catalogByUrl.set((normalizeJobUrl(j.source_url) || j.source_url).toLowerCase(), j.id);
      }
    }

    for (const opp of scanResult.opportunities) {
      const normUrl = opp.applyUrl ? (normalizeJobUrl(opp.applyUrl) || opp.applyUrl).toLowerCase() : null;
      const existing = byFp.get(opp.fingerprint) || (normUrl ? byNormUrl.get(normUrl) : null);

      if (existing) {
        duplicatesInDbCount += 1;
        // Merge provenance & enrich missing metadata without resurfacing dismissed jobs
        const mergedProv = mergeProvenance(existing.provenance, opp.provenance);
        await prisma.gmailOpportunity
          .update({
            where: { id: existing.id },
            data: {
              provenance: mergedProv,
              compensation: existing.compensation || opp.compensation,
              applicationDeadline: existing.applicationDeadline || (opp.applicationDeadline ? new Date(opp.applicationDeadline) : null),
              applyUrl: existing.applyUrl || opp.applyUrl,
              originalUrl: existing.originalUrl || opp.originalUrl,
              applyUrlStatus: existing.applyUrl ? existing.applyUrlStatus : opp.applyUrlStatus,
              skills: existing.skills && existing.skills.length ? existing.skills : opp.skills,
              structuredDetails: existing.structuredDetails || opp.structuredDetails,
              updatedAt: new Date(),
            },
          })
          .catch(() => {});
        continue;
      }

      const linkedCatalogId = normUrl ? catalogByUrl.get(normUrl) || null : null;
      const created = await prisma.gmailOpportunity
        .create({
          data: {
            userId: Number(userId),
            fingerprint: opp.fingerprint,
            gmailMessageId: opp.gmailMessageId,
            gmailThreadId: opp.gmailThreadId,
            category: opp.category,
            title: opp.title,
            company: opp.company,
            location: opp.location,
            workArrangement: opp.workArrangement,
            employmentType: opp.employmentType,
            compensation: opp.compensation,
            skills: opp.skills || [],
            applicationDeadline: opp.applicationDeadline ? new Date(opp.applicationDeadline) : null,
            originalUrl: opp.originalUrl,
            applyUrl: opp.applyUrl,
            applyUrlStatus: opp.applyUrlStatus || "UNAVAILABLE",
            sourceName: opp.sourceName,
            senderEmail: opp.senderEmail,
            emailSubject: opp.emailSubject,
            receivedAt: opp.receivedAt ? new Date(opp.receivedAt) : null,
            confidence: opp.confidence || 70,
            status: linkedCatalogId ? "saved" : "new",
            engineJobId: linkedCatalogId ? BigInt(linkedCatalogId) : null,
            structuredDetails: opp.structuredDetails || null,
            provenance: opp.provenance || [],
          },
        })
        .catch(() => null);

      if (created) {
        newPersistedCount += 1;
        byFp.set(created.fingerprint, created);
        if (normUrl) byNormUrl.set(normUrl, created);
      }
    }
  } else {
    newPersistedCount = scanResult.opportunities.length;
  }

  // Record processed message IDs idempotently
  if (prisma.gmailProcessedMessage && typeof prisma.gmailProcessedMessage.upsert === "function") {
    for (const pm of scanResult.processedMessages) {
      await prisma.gmailProcessedMessage
        .upsert({
          where: { userId_gmailMessageId: { userId: Number(userId), gmailMessageId: pm.gmailMessageId } },
          update: {
            category: pm.category,
            confidence: pm.confidence,
            opportunitiesFound: pm.opportunitiesFound,
            parseStatus: pm.parseStatus,
            processedAt: new Date(),
          },
          create: {
            userId: Number(userId),
            gmailMessageId: pm.gmailMessageId,
            gmailThreadId: pm.gmailThreadId,
            category: pm.category,
            confidence: pm.confidence,
            opportunitiesFound: pm.opportunitiesFound,
            receivedAt: pm.receivedAt,
            parseStatus: pm.parseStatus,
          },
        })
        .catch(() => {});
    }
  }

  const finalStats = {
    ...scanResult.stats,
    newOpportunitiesCount: newPersistedCount,
    duplicatesSkipped: scanResult.stats.duplicatesSkipped + duplicatesInDbCount,
  };
  finalStats.skipped.duplicate = finalStats.duplicatesSkipped;

  let finalStatus = scanResult.status;
  let finalMessage = scanResult.message;
  if (newPersistedCount === 0 && duplicatesInDbCount > 0 && scanResult.applicationUpdates.length === 0) {
    finalStatus = "NO_NEW_OPPORTUNITIES";
    finalMessage = `Scanned ${finalStats.emailsScanned} emails — found ${duplicatesInDbCount} job(s) already in your Gmail discovery feed, 0 new.`;
  } else if (newPersistedCount > 0 || scanResult.applicationUpdates.length > 0) {
    finalMessage = `Synced ${finalStats.emailsScanned} emails: discovered ${newPersistedCount} new job opportunit${newPersistedCount === 1 ? "y" : "ies"} and ${scanResult.applicationUpdates.length} application status update(s).`;
  }

  if (prisma.user && typeof prisma.user.update === "function") {
    await prisma.user
      .update({
        where: { id: Number(userId) },
        data: {
          gmailLastSyncAt: new Date(),
          gmailLastSyncStatus: finalStatus,
          gmailLastSyncStats: finalStats,
        },
      })
      .catch(() => {});
  }

  // Return active persisted opportunities (newest first, never including dismissed ones)
  let activeOpportunities = scanResult.opportunities;
  if (prisma.gmailOpportunity && typeof prisma.gmailOpportunity.findMany === "function") {
    const persisted = await prisma.gmailOpportunity
      .findMany({
        where: { userId: Number(userId), status: { not: "dismissed" } },
        orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
        take: 100,
      })
      .catch(() => null);
    if (Array.isArray(persisted)) {
      activeOpportunities = persisted.map(serializeOpportunity);
    }
  }

  return {
    status: finalStatus,
    message: finalMessage,
    opportunities: activeOpportunities,
    applicationUpdates: scanResult.applicationUpdates,
    messages: scanResult.applicationUpdates,
    stats: finalStats,
  };
}

async function listUserOpportunities(userId, { status = "active", search = "", category = "", limit = 100 } = {}) {
  if (!prisma.gmailOpportunity || typeof prisma.gmailOpportunity.findMany !== "function") {
    return [];
  }
  const where = { userId: Number(userId) };
  if (status === "active") where.status = { not: "dismissed" };
  else if (status && status !== "all") where.status = status;
  if (category) where.category = category;

  const rows = await prisma.gmailOpportunity.findMany({
    where,
    orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
    take: Math.min(Math.max(Number(limit) || 100, 1), 200),
  });

  const q = String(search || "").trim().toLowerCase();
  const filtered = q
    ? rows.filter((r) =>
        `${r.title || ""} ${r.company || ""} ${r.location || ""} ${(r.skills || []).join(" ")}`.toLowerCase().includes(q),
      )
    : rows;

  return filtered.map(serializeOpportunity);
}

async function saveOpportunityForUser(userId, userRole, opportunityId) {
  const opp = await prisma.gmailOpportunity.findFirst({
    where: { id: Number(opportunityId), userId: Number(userId) },
  });
  if (!opp) {
    const err = new Error("Opportunity not found");
    err.status = 404;
    throw err;
  }

  const { ingestJob } = require("./ingestionService");
  const isAdmin = isAdminRole(userRole);
  let resolvedJobId = opp.engineJobId ? BigInt(opp.engineJobId) : null;

  if (!resolvedJobId) {
    const ingested = await ingestJob({
      title: opp.title,
      company: opp.company,
      description: opp.structuredDetails?.overview || opp.emailSubject || `${opp.title} at ${opp.company}`,
      location: opp.location || null,
      remoteType: opp.workArrangement || null,
      jobType: opp.employmentType || null,
      salaryText: opp.compensation || null,
      skills: opp.skills || [],
      structuredDetails: opp.structuredDetails || null,
      applicationDeadline: opp.applicationDeadline || null,
      sourceName: "gmail",
      sourceType: "EMAIL",
      platform: opp.sourceName ? opp.sourceName.toLowerCase() : "gmail",
      sourceUrl: opp.applyUrl || opp.originalUrl || `internal://gmail-opp/${opp.id}`,
      externalJobId: `gmail-opp-${opp.fingerprint.slice(0, 24)}`,
      postedAt: opp.receivedAt || new Date(),
      ownerUserId: isAdmin ? null : Number(userId),
      createdByUserId: Number(userId),
      createdByRole: isAdmin ? "ADMIN" : "USER",
      visibility: isAdmin ? "GLOBAL" : "PRIVATE",
      sourceProvenance: opp.provenance || [],
    });
    resolvedJobId = BigInt(ingested.status === "duplicate" ? ingested.canonicalJobId : ingested.jobId);
  }

  if (!isAdmin && prisma.savedJob && typeof prisma.savedJob.upsert === "function") {
    await prisma.savedJob
      .upsert({
        where: { userId_jobId: { userId: Number(userId), jobId: resolvedJobId } },
        update: {},
        create: { userId: Number(userId), jobId: resolvedJobId },
      })
      .catch(() => {});
  }

  const updated = await prisma.gmailOpportunity.update({
    where: { id: opp.id },
    data: { status: "saved", engineJobId: resolvedJobId, updatedAt: new Date() },
  });

  return { opportunity: serializeOpportunity(updated), jobId: Number(resolvedJobId) };
}

async function trackOpportunityForUser(userId, userRole, opportunityId, body = {}) {
  const opp = await prisma.gmailOpportunity.findFirst({
    where: { id: Number(opportunityId), userId: Number(userId) },
  });
  if (!opp) {
    const err = new Error("Opportunity not found");
    err.status = 404;
    throw err;
  }

  if (isAdminRole(userRole)) {
    const err = new Error("Application tracking is only available for user accounts.");
    err.status = 403;
    throw err;
  }

  const saved = await saveOpportunityForUser(userId, userRole, opportunityId);
  const jobIdBig = BigInt(saved.jobId);
  const desiredStatus = typeof body.status === "string" && body.status.trim() ? body.status.trim().slice(0, 50) : "Interested";

  let trackedJob = await prisma.trackedJob.findFirst({
    where: { userId: Number(userId), engineJobId: jobIdBig },
  });

  if (trackedJob) {
    trackedJob = await prisma.trackedJob.update({
      where: { id: trackedJob.id },
      data: {
        status: desiredStatus,
        deletedAt: null,
        deletedBy: null,
        deletionReason: null,
      },
    });
  } else {
    trackedJob = await prisma.trackedJob.create({
      data: {
        userId: Number(userId),
        company: opp.company,
        role: opp.title,
        status: desiredStatus,
        applicationDate: new Date(),
        notes: opp.senderEmail ? `Discovered via Gmail (${opp.senderEmail})` : "Discovered via Gmail",
        sourceName: "gmail",
        platform: opp.sourceName ? opp.sourceName.toLowerCase() : null,
        sourceUrl: opp.applyUrl || opp.originalUrl || null,
        externalJobId: null,
        description: opp.structuredDetails?.overview || opp.emailSubject || null,
        location: opp.location || null,
        salaryText: opp.compensation || null,
        skills: opp.skills || [],
        applicationDeadline: opp.applicationDeadline || null,
        structuredDetails: opp.structuredDetails || null,
        engineJobId: jobIdBig,
        visibility: "PRIVATE",
        createdByRole: "USER",
        jobType: opp.employmentType || null,
        remoteType: opp.workArrangement || null,
      },
    });
  }

  const updated = await prisma.gmailOpportunity.update({
    where: { id: opp.id },
    data: { status: "applied", engineJobId: jobIdBig, updatedAt: new Date() },
  });

  return { opportunity: serializeOpportunity(updated), trackedJob, jobId: Number(jobIdBig) };
}

async function dismissOpportunityForUser(userId, opportunityId) {
  const existing = await prisma.gmailOpportunity.findFirst({
    where: { id: Number(opportunityId), userId: Number(userId) },
  });
  if (!existing) {
    const err = new Error("Opportunity not found");
    err.status = 404;
    throw err;
  }
  const updated = await prisma.gmailOpportunity.update({
    where: { id: existing.id },
    data: { status: "dismissed", updatedAt: new Date() },
  });
  return serializeOpportunity(updated);
}

module.exports = {
  withGmailRetry,
  fetchAllGmailMessageIds,
  scanAndExtractGmail,
  syncGmailForUser,
  listUserOpportunities,
  saveOpportunityForUser,
  trackOpportunityForUser,
  dismissOpportunityForUser,
  serializeOpportunity,
};
