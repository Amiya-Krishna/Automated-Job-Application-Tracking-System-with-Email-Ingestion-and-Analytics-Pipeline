const { query, withDbRetry } = require("../lib/prisma");
const runWithDbRetry = typeof withDbRetry === "function" ? withDbRetry : (fn) => fn(0);
const { normalize, contentHash, parseSafeDate } = require("./textUtils");
const { findDuplicate } = require("./dedupService");
const { matchQueue, isQueueReady } = require("../queue");
const queueUsable = (q) => (typeof isQueueReady === "function" ? isQueueReady(q) : Boolean(q && (!q.opts?.connection || q.opts.connection.status === "ready")));
const { normalizeJobUrl } = require("./jobUrl");
const { scoreTfIdf } = require("./matchingService");
const {
  VISIBILITY,
  CREATOR_ROLE,
  SOURCE_TYPES,
  normalizeOrigin,
} = require("./visibility");
const { logSystemActivity } = require("./systemActivityService");
const { classifyJobInformation } = require("./jobClassifier");

function resolveSourceType(sourceName, explicitSourceType) {
  if (explicitSourceType && Object.values(SOURCE_TYPES).includes(explicitSourceType)) {
    return explicitSourceType;
  }
  const s = String(sourceName || "").toLowerCase();
  if (s === "manual") return SOURCE_TYPES.MANUAL;
  if (s === "gmail" || s === "email") return SOURCE_TYPES.EMAIL;
  if (s === "extension" || s === "browser_extension") return SOURCE_TYPES.BROWSER_EXTENSION;
  return SOURCE_TYPES.DISCOVERY;
}

async function scoreInlineBestEffort(jobId, ownerUserId) {
  try {
    const { rows: jobRows } = await query("SELECT * FROM jobs WHERE id = $1 AND deleted_at IS NULL", [jobId]);
    const job = jobRows[0];
    if (!job || String(job.description || "").trim().length < 20) return;

    const profiles = ownerUserId
      ? (await query(
          "SELECT up.* FROM user_profile up JOIN users u ON u.id = up.user_id WHERE up.user_id = $1 AND u.role = 'user'",
          [ownerUserId],
        )).rows
      : (await query(
          "SELECT up.* FROM user_profile up JOIN users u ON u.id = up.user_id WHERE up.user_id IS NOT NULL AND u.role = 'user'",
        )).rows;
    if (!profiles.length) return;

    const { rows: corpusRows } = await query(
      "SELECT description FROM jobs WHERE id != $1 AND deleted_at IS NULL AND length(trim(description)) >= 20 AND (owner_user_id IS NULL OR owner_user_id = $2::int) ORDER BY scraped_at DESC LIMIT 200",
      [jobId, ownerUserId || null],
    );
    const corpus = corpusRows.map((r) => r.description);

    let bestScore = -1;
    for (const profile of profiles) {
      const result = scoreTfIdf(job, profile, corpus);
      if (result.score > bestScore) bestScore = result.score;
      await query(
        `INSERT INTO match_scores (job_id, profile_id, method, score, explanation)
         VALUES ($1,$2,$3,$4,$5::jsonb)
         ON CONFLICT (job_id, profile_id, method) DO UPDATE
           SET score = $4, explanation = $5::jsonb, scored_at = now()`,
        [job.id, profile.id, result.method, result.score, JSON.stringify(result.explanation)],
      );
    }
    if (bestScore >= 0) {
      const newStatus = bestScore >= 70 ? "matched" : "scored";
      await query("UPDATE jobs SET status = $1 WHERE id = $2 AND status = 'new'", [newStatus, jobId]);
    }
  } catch (err) {
    console.warn("[ingestionService] inline scoring skipped:", err?.message || err);
  }
}

async function enqueueOrScoreMatch(jobId, ownerUserId, description) {
  if (String(description || "").trim().length < 20) return;
  if (queueUsable(matchQueue)) {
    try {
      await matchQueue.add(
        "score",
        { jobId, ownerUserId: ownerUserId || undefined },
        { attempts: 3, backoff: { type: "exponential", delay: 3000 } },
      );
      return;
    } catch (err) {
      console.warn("[ingestionService] matchQueue add failed, falling back to inline scoring:", err?.message);
    }
  }
  await scoreInlineBestEffort(jobId, ownerUserId);
}

/**
 * Single entrypoint for job ingestion across discovery, manual, email, and browser extension.
 *
 * Role-based visibility invariant:
 *  - ADMIN-created jobs (createdByRole === 'ADMIN') => visibility = 'GLOBAL', ownerUserId = null
 *    regardless of source (MANUAL, EMAIL, BROWSER_EXTENSION, DISCOVERY).
 *  - USER-created jobs  (createdByRole === 'USER')  => visibility = 'PRIVATE', ownerUserId = creator
 *    regardless of source.
 */
async function ingestJob(payload) {
  const sourceRes = await query("SELECT id, scope, name FROM job_sources WHERE name = $1", [
    payload.sourceName,
  ]);
  if (!sourceRes.rows.length) {
    throw new Error(`Unknown job source: ${payload.sourceName}`);
  }
  const sourceId = sourceRes.rows[0].id;
  const sourceScope = sourceRes.rows[0].scope;

  let createdByRole;
  let visibility;
  let ownerUserId;
  let createdByUserId;

  if (payload.createdByRole === CREATOR_ROLE.ADMIN) {
    createdByRole = CREATOR_ROLE.ADMIN;
    visibility = VISIBILITY.GLOBAL;
    ownerUserId = null;
    createdByUserId = payload.createdByUserId ? Number(payload.createdByUserId) : null;
  } else if (payload.createdByRole === CREATOR_ROLE.USER) {
    const uid = Number(payload.ownerUserId || payload.createdByUserId);
    if (!Number.isInteger(uid) || uid < 1) {
      throw new Error(`Jobs created by a USER ("${payload.sourceName}") need an ownerUserId`);
    }
    createdByRole = CREATOR_ROLE.USER;
    visibility = VISIBILITY.PRIVATE;
    ownerUserId = uid;
    createdByUserId = uid;
  } else if (sourceScope === "global") {
    // Legacy/discovery caller without explicit createdByRole -> discovery source is always GLOBAL admin job.
    createdByRole = CREATOR_ROLE.ADMIN;
    visibility = VISIBILITY.GLOBAL;
    ownerUserId = null;
    createdByUserId = payload.createdByUserId ? Number(payload.createdByUserId) : null;
  } else {
    // Private source without explicit createdByRole -> requires an ownerUserId.
    const uid = Number(payload.ownerUserId || payload.createdByUserId);
    if (!Number.isInteger(uid) || uid < 1) {
      throw new Error(`Jobs from the private source "${payload.sourceName}" need an ownerUserId`);
    }
    createdByRole = CREATOR_ROLE.USER;
    visibility = VISIBILITY.PRIVATE;
    ownerUserId = uid;
    createdByUserId = uid;
  }

  const sourceType = resolveSourceType(payload.sourceName, payload.sourceType);
  const { platform: normalizedPlatform } = normalizeOrigin(payload.sourceName, payload.platform);
  const platform = payload.platform
    ? String(payload.platform).trim().toLowerCase().slice(0, 50)
    : normalizedPlatform || (sourceScope === "global" ? String(payload.sourceName).toLowerCase() : null);

  const cleanUrl = normalizeJobUrl(payload.sourceUrl) || payload.sourceUrl || `internal://job/${Date.now()}`;
  const cleanDescription = typeof payload.description === "string" ? payload.description : "";
  const safePostedAt = parseSafeDate(payload.postedAt);

  const classified = classifyJobInformation({
    title: payload.title,
    company: payload.company,
    location: payload.location,
    remoteType: payload.remoteType,
    salaryText: payload.salaryText,
    jobType: payload.jobType,
    experienceLevel: payload.experienceLevel,
    skills: payload.skills,
    description: cleanDescription,
    structuredDetails: payload.structuredDetails,
    applicationDeadline: payload.applicationDeadline || payload.validThrough,
    duration: payload.duration,
    openings: payload.openings,
    department: payload.department,
    platform,
  });

  const experienceLevel = typeof payload.experienceLevel === "string" && payload.experienceLevel.trim()
    ? payload.experienceLevel.trim().slice(0, 40)
    : classified.experienceLevel
      ? String(classified.experienceLevel).slice(0, 40)
      : null;
  const jobType = typeof payload.jobType === "string" && payload.jobType.trim()
    ? payload.jobType.trim().slice(0, 40)
    : classified.employmentType
      ? String(classified.employmentType).slice(0, 40)
      : null;
  const remoteType = typeof payload.remoteType === "string" && payload.remoteType.trim()
    ? payload.remoteType.trim().slice(0, 20)
    : classified.workArrangement
      ? String(classified.workArrangement).slice(0, 20)
      : null;

  const conflictTarget = visibility === VISIBILITY.PRIVATE
    ? "(owner_user_id, source_id, external_job_id) WHERE owner_user_id IS NOT NULL AND deleted_at IS NULL"
    : "(source_id, external_job_id) WHERE owner_user_id IS NULL AND deleted_at IS NULL";

  const salaryText = typeof payload.salaryText === "string" && payload.salaryText.trim()
    ? payload.salaryText.trim().slice(0, 255)
    : classified.compensation
      ? String(classified.compensation).slice(0, 255)
      : null;
  const skills = classified.skills.slice(0, 30);

  const normalizedPayload = {
    ...payload,
    description: cleanDescription,
    sourceUrl: cleanUrl,
    postedAt: safePostedAt,
  };

  const normalizedCompany = normalize(payload.company);
  const upserted = await runWithDbRetry(
    () =>
      query(
        `INSERT INTO companies (name, normalized_name)
         VALUES ($1, $2)
         ON CONFLICT (normalized_name) DO UPDATE SET name = companies.name
         RETURNING id`,
        [payload.company, normalizedCompany],
      ),
    { maxRetries: 2, baseDelayMs: 250, operation: "upsert_company" },
  );
  const companyId = upserted.rows[0].id;

  const duplicate = await findDuplicate({
    title: payload.title,
    company: payload.company,
    description: cleanDescription,
    companyId,
    postedAt: safePostedAt,
    ownerUserId,
    visibility,
  });

  const hash = contentHash(normalizedPayload);
  const normalizedTitle = normalize(payload.title);

  if (duplicate) {
    const inserted = await query(
      `INSERT INTO jobs (company_id, title, normalized_title, description, location,
                          remote_type, source_id, source_url, external_job_id,
                          canonical_job_id, status, posted_at, content_hash, salary_text, skills,
                          owner_user_id, created_by_user_id, created_by_role, visibility, source_type, platform, experience_level, job_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'duplicate',$11::timestamptz,$12,$13,$14::text[],$15::int,$16::int,$17,$18,$19,$20,$21,$22)
       ON CONFLICT ${conflictTarget} DO NOTHING
       RETURNING id`,
      [
        companyId,
        payload.title,
        normalizedTitle,
        cleanDescription,
        payload.location || null,
        remoteType,
        sourceId,
        cleanUrl,
        payload.externalJobId || null,
        duplicate.id,
        safePostedAt,
        hash,
        salaryText,
        skills,
        ownerUserId,
        createdByUserId,
        createdByRole,
        visibility,
        sourceType,
        platform,
        experienceLevel,
        jobType,
      ],
    );

    if (ownerUserId) {
      await enqueueOrScoreMatch(duplicate.id, ownerUserId, cleanDescription);
    }

    return {
      status: "duplicate",
      canonicalJobId: duplicate.id,
      jobId: inserted.rows[0]?.id,
    };
  }

  const inserted = await query(
    `INSERT INTO jobs (company_id, title, normalized_title, description, location,
                        remote_type, source_id, source_url, external_job_id,
                        status, posted_at, content_hash, salary_text, skills,
                        owner_user_id, created_by_user_id, created_by_role, visibility, source_type, platform, experience_level, job_type)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'new',$10::timestamptz,$11,$12,$13::text[],$14::int,$15::int,$16,$17,$18,$19,$20,$21)
     ON CONFLICT ${conflictTarget} DO UPDATE SET scraped_at = now(),
       posted_at = COALESCE(EXCLUDED.posted_at, jobs.posted_at),
       salary_text = COALESCE(EXCLUDED.salary_text, jobs.salary_text),
       experience_level = COALESCE(EXCLUDED.experience_level, jobs.experience_level),
       job_type = COALESCE(EXCLUDED.job_type, jobs.job_type),
       skills = CASE WHEN cardinality(EXCLUDED.skills) > 0 THEN EXCLUDED.skills ELSE jobs.skills END
     RETURNING id`,
    [
      companyId,
      payload.title,
      normalizedTitle,
      cleanDescription,
      payload.location || null,
      remoteType,
      sourceId,
      cleanUrl,
      payload.externalJobId || null,
      safePostedAt,
      hash,
      salaryText,
      skills,
      ownerUserId,
      createdByUserId,
      createdByRole,
      visibility,
      sourceType,
      platform,
      experienceLevel,
      jobType,
    ],
  );
  const jobId = inserted.rows[0].id;

  await query("UPDATE jobs SET canonical_job_id = $1 WHERE id = $1", [jobId]);
  try {
    const provenanceEntry = Array.isArray(payload.sourceProvenance)
      ? payload.sourceProvenance
      : [{ sourceType, platform: platform || payload.sourceName || "unknown", url: cleanUrl, capturedAt: new Date().toISOString() }];
    await query(
      `UPDATE jobs
          SET structured_details = $2::jsonb,
              application_deadline = COALESCE($3::timestamptz, application_deadline),
              source_provenance = CASE
                WHEN source_provenance IS NULL OR source_provenance = '[]'::jsonb THEN $4::jsonb
                ELSE source_provenance
              END
        WHERE id = $1`,
      [
        jobId,
        JSON.stringify(classified.structuredDetails),
        classified.applicationDeadline ? new Date(classified.applicationDeadline) : null,
        JSON.stringify(provenanceEntry),
      ],
    );
  } catch {
    // Unmigrated database or SQL test mock: serialize paths also classify dynamically on read.
  }
  await enqueueOrScoreMatch(jobId, ownerUserId, cleanDescription);

  await logSystemActivity({
    actorUserId: createdByUserId,
    actorRole: createdByRole,
    action: "job_created",
    targetType: "job",
    targetId: String(jobId),
    summary: `${createdByRole === CREATOR_ROLE.ADMIN ? "Admin" : "User"} added ${visibility.toLowerCase()} job "${payload.title}" at ${payload.company} (${sourceType})`,
  });

  return {
    status: "new",
    jobId,
    visibility,
    createdByRole,
    sourceType,
    skills,
    structuredDetails: classified.structuredDetails,
    applicationDeadline: classified.applicationDeadline,
  };
}

/**
 * Safely reclassify existing `jobs` rows whose `skills` or `structured_details`
 * were stored with older uncleaned extraction logic (no rows deleted).
 */
async function reclassifyStoredJobs({ limit = 500 } = {}) {
  const { rows } = await query(
    `SELECT j.id, j.title, c.name AS company_name, j.description, j.location,
            j.remote_type, j.salary_text, j.job_type, j.experience_level, j.skills,
            j.structured_details, j.application_deadline
       FROM jobs j
       LEFT JOIN companies c ON c.id = j.company_id
      WHERE j.deleted_at IS NULL
      ORDER BY j.id DESC
      LIMIT $1`,
    [limit],
  );

  let updated = 0;
  for (const row of rows) {
    const classified = classifyJobInformation({
      title: row.title,
      company: row.company_name,
      description: row.description,
      location: row.location,
      remoteType: row.remote_type,
      salaryText: row.salary_text,
      jobType: row.job_type,
      experienceLevel: row.experience_level,
      skills: row.skills,
      structuredDetails: row.structured_details,
      applicationDeadline: row.application_deadline,
    });
    const prevSkills = Array.isArray(row.skills) ? row.skills : [];
    const changed =
      JSON.stringify(prevSkills) !== JSON.stringify(classified.skills) ||
      !row.structured_details;
    if (!changed) continue;
    await query(
      `UPDATE jobs
          SET skills = $2::text[],
              structured_details = $3::jsonb,
              remote_type = COALESCE(remote_type, $4),
              salary_text = COALESCE(salary_text, $5),
              job_type = COALESCE(job_type, $6),
              application_deadline = COALESCE(application_deadline, $7::timestamptz)
        WHERE id = $1`,
      [
        row.id,
        classified.skills,
        JSON.stringify(classified.structuredDetails),
        classified.workArrangement ? String(classified.workArrangement).slice(0, 20) : null,
        classified.compensation ? String(classified.compensation).slice(0, 255) : null,
        classified.employmentType ? String(classified.employmentType).slice(0, 40) : null,
        classified.applicationDeadline ? new Date(classified.applicationDeadline) : null,
      ],
    );
    updated += 1;
  }
  return { inspected: rows.length, updated };
}

module.exports = { ingestJob, reclassifyStoredJobs };
