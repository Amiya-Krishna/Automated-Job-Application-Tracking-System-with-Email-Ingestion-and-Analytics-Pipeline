const { query } = require("../lib/prisma");
const { normalize, contentHash, titleSimilarity, parseSafeDate } = require("./textUtils");
const { TfIdf } = require("natural");

const FUZZY_THRESHOLD = 0.85;
const DATE_WINDOW_DAYS = 14;

function descriptionSimilarity(a, b) {
  const tfidf = new TfIdf();
  tfidf.addDocument(normalize(a));
  tfidf.addDocument(normalize(b));

  const termsA = tfidf.listTerms(0);
  const termsB = tfidf.listTerms(1);
  const vecA = {},
    vecB = {};
  termsA.forEach((t) => (vecA[t.term] = t.tfidf));
  termsB.forEach((t) => (vecB[t.term] = t.tfidf));

  const terms = new Set([...Object.keys(vecA), ...Object.keys(vecB)]);
  let dot = 0,
    normA = 0,
    normB = 0;
  for (const t of terms) {
    const va = vecA[t] || 0,
      vb = vecB[t] || 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Finds an existing job matching `newJob` (exact hash, then fuzzy).
 * Returns { id } of the canonical duplicate, or null if genuinely new.
 * newJob: { title, company, description, companyId, postedAt, ownerUserId }
 *
 * Scoped by ownership:
 *  - A GLOBAL job (ownerUserId null/undefined) only matches existing GLOBAL jobs
 *    (visibility = 'GLOBAL' AND owner_user_id IS NULL) — never a user's private job.
 *  - A PRIVATE job (ownerUserId set) may match a GLOBAL job or one of the SAME owner's
 *    private jobs — never another user's private job.
 */
async function findDuplicate(newJob) {
  const hash = contentHash(newJob);
  const owner = newJob.ownerUserId ? Number(newJob.ownerUserId) : null;

  const scopeClause = owner
    ? "((visibility = 'GLOBAL' AND owner_user_id IS NULL) OR owner_user_id = $2::int)"
    : "(visibility = 'GLOBAL' AND owner_user_id IS NULL AND $2::int IS NULL)";

  const exact = await query(
    `SELECT id FROM jobs
      WHERE content_hash = $1 AND deleted_at IS NULL AND ${scopeClause}
      ORDER BY (owner_user_id IS NULL) DESC, id ASC
      LIMIT 1`,
    [hash, owner],
  );
  if (exact.rows.length) return { id: exact.rows[0].id, matchType: "exact" };

  if (!newJob.companyId) return null;
  if (!String(newJob.description || "").trim()) return null;

  const candidatesScope = owner
    ? "((visibility = 'GLOBAL' AND owner_user_id IS NULL) OR owner_user_id = $4::int)"
    : "(visibility = 'GLOBAL' AND owner_user_id IS NULL AND $4::int IS NULL)";

  const safePostedAt = parseSafeDate(newJob.postedAt);

  const candidates = await query(
    `SELECT id, normalized_title, description FROM jobs
     WHERE company_id = $1
       AND deleted_at IS NULL
       AND ${candidatesScope}
       AND length(trim(description)) > 0
       AND ($2::timestamptz IS NULL OR posted_at BETWEEN $2::timestamptz - make_interval(days => $3::int)
                                                       AND $2::timestamptz + make_interval(days => $3::int))
     ORDER BY (owner_user_id IS NULL) DESC, id ASC`,
    [newJob.companyId, safePostedAt, DATE_WINDOW_DAYS, owner],
  );

  for (const candidate of candidates.rows) {
    const titleSim = titleSimilarity(newJob.title, candidate.normalized_title);
    const descSim = descriptionSimilarity(
      newJob.description,
      candidate.description,
    );
    const combined = 0.4 * titleSim + 0.6 * descSim;
    if (combined > FUZZY_THRESHOLD) {
      return { id: candidate.id, matchType: "fuzzy", score: combined };
    }
  }
  return null;
}

module.exports = { findDuplicate, contentHash, descriptionSimilarity };
