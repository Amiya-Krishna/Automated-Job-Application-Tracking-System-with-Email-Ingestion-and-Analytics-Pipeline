const crypto = require("crypto");
const natural = require("natural");

const STOPWORDS = new Set(natural.stopwords);

function normalize(str = "") {
  return str
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(str = "") {
  return normalize(str)
    .split(" ")
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

function contentHash({ title, company, description }) {
  const base = `${normalize(title)}|${normalize(company)}|${normalize(
    description
  ).slice(0, 500)}`;
  return crypto.createHash("sha256").update(base).digest("hex");
}

// Jaro-Winkler via `natural`'s implementation
function titleSimilarity(a, b) {
  return natural.JaroWinklerDistance(normalize(a), normalize(b), {});
}

// Strips HTML markup from third-party job descriptions (e.g. Remotive's API
// returns descriptions as an HTML fragment) before they're stored/ingested.
// Deliberately dependency-free (regex-based, not a DOM/HTML parser) — this
// app has no HTML sanitizer library installed and descriptions are only
// ever stored as plain text and read back as text (never rendered with
// dangerouslySetInnerHTML), so a full parser would be overkill.
//
// Order matters here, on purpose:
//   1. <script>/<style> CONTENT is removed first, not just the tags — a
//      plain tag-strip would delete "<script>" and "</script>" but leave
//      the JS source sitting in the middle of the plain-text description.
//   2. HTML comments are removed the same way.
//   3. Block-level tags become newlines before the generic tag-strip runs,
//      so paragraphs/list items don't collapse into one run-on line.
//   4. All remaining tags are stripped (pass 1).
//   5. Entities are decoded — with `&amp;` decoded LAST. Decoding it first
//      would let a double-encoded payload like
//      "&amp;lt;script&amp;gt;...&amp;lt;/script&amp;gt;" unmask one level
//      to "&lt;script&gt;...&lt;/script&gt;" and then get decoded AGAIN by
//      the &lt;/&gt; step into a literal, tag-shaped "<script>...</script>"
//      string. Decoding &amp; last means a double-encoded sequence only
//      ever resolves one level, landing on inert text ("&lt;script&gt;")
//      instead of resurrecting real angle brackets.
//   6. Tags are stripped a second time — any tag-shaped text that could
//      only have appeared as a result of decoding (i.e. it was encoded, not
//      literal, in the source) is removed rather than trusted, so the
//      final text can never contain something that looks like a live tag.
function stripHtml(html = "") {
  if (typeof html !== "string" || !html) return "";

  let text = html;

  // Remove <script>...</script> and <style>...</style> INCLUDING their
  // content, and HTML comments, before any generic tag-stripping.
  text = text.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "");
  text = text.replace(/<!--[\s\S]*?-->/g, "");

  // Turn block-level structure into whitespace before stripping tags, so
  // the plain text stays readable instead of running together.
  text = text.replace(/<\/(p|div|li|h[1-6])>/gi, "\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<li[^>]*>/gi, "- ");

  // Strip all remaining tags (pass 1).
  text = text.replace(/<[^>]*>/g, "");

  // Decode entities — &amp; last (see rationale above).
  text = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/&rsquo;/gi, "\u2019")
    .replace(/&ldquo;/gi, "\u201c")
    .replace(/&rdquo;/gi, "\u201d")
    .replace(/&amp;/gi, "&");

  // Strip tags a second time: catches anything tag-shaped that only exists
  // because it was HTML-encoded in the source (never trust decoded output
  // as safe to leave un-stripped).
  text = text.replace(/<[^>]*>/g, "");

  // Collapse whitespace left behind by tag/content removal.
  text = text
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return text;
}

// Safely normalizes incoming date values (Date, ISO 8601, RFC 2822, or finite epoch ms)
// into a valid JS Date object, or null when missing / malformed / invalid.
// Never casts arbitrary words, relative phrases ("2 days ago"), or calendar overflows
// like "2026-02-31" into bogus timestamps.
function parseSafeDate(value) {
  if (value === null || value === undefined || value === "") return null;

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    const yr = d.getUTCFullYear();
    return yr >= 1970 && yr <= 2100 ? d : null;
  }

  if (typeof value !== "string") return null;
  const s = value.trim();
  if (!s || s.length > 100) return null;

  // Reject pure digits or obvious non-date tokens (e.g. "123", "2 days ago", "test 1")
  if (/^\d+$/.test(s)) return null;
  if (/^(null|undefined|nan|invalid|n\/a|none|tbd)$/i.test(s)) return null;

  // Strict YYYY-MM-DD calendar check to reject rollover dates like 2026-02-31
  const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (y < 1970 || y > 2100 || m < 1 || m > 12 || day < 1 || day > 31) return null;
    const d = new Date(Date.UTC(y, m - 1, day));
    if (
      d.getUTCFullYear() !== y ||
      d.getUTCMonth() + 1 !== m ||
      d.getUTCDate() !== day
    ) {
      return null;
    }
    return d;
  }

  // Must resemble an ISO timestamp, slash/dash date, or standard month-name date
  const looksLikeDate =
    /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(s) ||
    /^\d{4}\/\d{1,2}\/\d{1,2}(?:\s+\d{1,2}:\d{2})?$/.test(s) ||
    /^(?:[A-Za-z]{3},\s*)?(?:\d{1,2}\s+)?[A-Za-z]{3,9}\s+\d{1,2}(?:,|\s)+\d{4}/.test(s) ||
    /^[A-Za-z]{3,9}\s+\d{1,2},\s*\d{4}/.test(s) ||
    /^\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}/.test(s);

  if (!looksLikeDate) return null;

  const parsed = new Date(s);
  if (Number.isNaN(parsed.getTime())) return null;
  const yr = parsed.getUTCFullYear();
  return yr >= 1970 && yr <= 2100 ? parsed : null;
}

/**
 * Escape all regex metacharacters (including forward slash) in a literal string
 * so it can be embedded safely into `new RegExp(...)`.
 */
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

function parsePositiveInt(value) {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value !== "string" && typeof value !== "bigint") return null;
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) return null;
  const n = Number(str);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

module.exports = { normalize, tokenize, contentHash, titleSimilarity, stripHtml, parseSafeDate, escapeRegex, parsePositiveInt, STOPWORDS };
