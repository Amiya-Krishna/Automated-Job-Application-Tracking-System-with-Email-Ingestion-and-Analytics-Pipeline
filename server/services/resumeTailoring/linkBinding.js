// Universal hyperlink extraction-binding, normalization, classification, and
// span resolution engine.
//
// Destinations observed in an uploaded PDF/DOCX are bound deterministically to
// the exact profile leaf or contact item whose visible text carried them.
// Leaves own stable ids ("prj2.h1", "exp1.h1", "crt1", ...) so bound links
// travel intact through reordering, rewording, and condensation. Nothing here
// relies on positional assumptions or guesses missing destinations.

const KNOWN_LABELS = [
  "Live Demo",
  "GitHub",
  "GitLab",
  "Certificate",
  "LeetCode",
  "HackerRank",
  "Codeforces",
  "Portfolio",
  "LinkedIn",
  "Website",
  "Repository",
  "Repo",
  "Demo",
];
// Labels flagged in linkReport.unlinkedLabels when plain text in a non-bullet leaf lacks a destination.
const REPORTED_LABELS = ["Live Demo", "GitHub", "Certificate"];

const KNOWN_HOST_RE = /^(?:www\.)?(?:linkedin\.com|github\.com|gitlab\.com|bitbucket\.org|leetcode\.com|hackerrank\.com|codeforces\.com|kaggle\.com|medium\.com|stackoverflow\.com|behance\.net|dribbble\.com)\/\S+/i;
const WWW_DOMAIN_RE = /^www\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24})(?:[/?#]\S*)?$/i;
const BARE_DOMAIN_RE = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+([a-z]{2,24})(?:[/?#]\S*)?$/;
const NON_WEB_EXTENSIONS = new Set([
  "js", "ts", "jsx", "tsx", "mjs", "cjs", "py", "rb", "cs", "cpp", "cc",
  "java", "kt", "swift", "php", "css", "scss", "sass", "less", "html", "htm",
  "json", "xml", "yml", "yaml", "toml", "ini", "sql", "txt", "md", "mdx",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv",
  "png", "jpg", "jpeg", "svg", "gif", "webp", "ico", "mp3", "mp4", "wav",
  "zip", "tar", "gz", "rar", "7z", "exe", "dll", "so", "dylib", "bin",
  "env", "log", "lock", "bak", "tmp", "map",
]);
const SAFE_SCHEME_RE = /^(?:https?:\/\/|mailto:|tel:)/i;
const UNSAFE_SCHEME_RE = /^(?:javascript|data|vbscript|file):/i;

function isWebsiteDomain(raw) {
  const s = String(raw || "").trim().replace(/[),;.!?]+$/, "");
  if (!s || /\s|@/.test(s)) return false;
  if (KNOWN_HOST_RE.test(s)) return true;
  const wwwMatch = s.match(WWW_DOMAIN_RE);
  if (wwwMatch) return !NON_WEB_EXTENSIONS.has(wwwMatch[1].toLowerCase());
  const bareMatch = s.match(BARE_DOMAIN_RE);
  return Boolean(bareMatch && !NON_WEB_EXTENSIONS.has(bareMatch[1]));
}

function hasWebUrl(text) {
  const str = String(text || "");
  if (/https?:\/\/\S+/i.test(str)) return true;
  for (const rawTok of str.split(/[\s|,;<>()[\]"']+/).filter(Boolean)) {
    if (rawTok.includes("@")) continue;
    if (isWebsiteDomain(rawTok)) return true;
  }
  return false;
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const compact = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Case-insensitive, whitespace-tolerant matches of `label` inside `text`. */
function locateLabel(text, label) {
  const tokens = String(label || "").trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const re = new RegExp(tokens.map(escapeRe).join("\\s*"), "gi");
  return [...String(text).matchAll(re)].map((m) => ({ start: m.index, end: m.index + m[0].length, text: m[0] }));
}

function isSafeHref(v) {
  const s = String(v || "").trim();
  return Boolean(s) && SAFE_SCHEME_RE.test(s) && !UNSAFE_SCHEME_RE.test(s);
}

/**
 * Safely normalizes an explicit URL or contact URI without fabricating missing
 * destinations or mutating valid URLs into unrelated targets.
 */
function normalizeHref(raw, hintType = null) {
  const s = String(raw || "").trim().replace(/[),;.!?]+$/, "");
  if (!s || UNSAFE_SCHEME_RE.test(s)) return null;
  if (/^mailto:/i.test(s)) {
    const addr = s.replace(/^mailto:/i, "").trim();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) ? `mailto:${addr}` : null;
  }
  if (/^tel:/i.test(s)) {
    const num = s.replace(/^tel:/i, "").replace(/[^\d+]/g, "");
    return /\d{7,}/.test(num) ? `tel:${num}` : null;
  }
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      return u.protocol === "http:" || u.protocol === "https:" ? s : null;
    } catch {
      return null;
    }
  }
  if (hintType === "email" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? `mailto:${s}` : null;
  }
  if (hintType === "phone" || /^\+?[\d()\s.-]{7,}$/.test(s)) {
    const digits = s.replace(/\D/g, "");
    if (digits.length >= 7 && digits.length <= 15 && !/[a-z]/i.test(s)) {
      return `tel:${s.replace(/[^\d+]/g, "")}`;
    }
    return null;
  }
  if (KNOWN_HOST_RE.test(s)) return `https://${s}`;
  if (isWebsiteDomain(s)) return `https://${s}`;
  return null;
}

/** Classifies a hyperlink into a canonical professional resume link type. */
function classifyLinkType(href, label = "") {
  const h = String(href || "").toLowerCase();
  const l = String(label || "").toLowerCase();
  if (h.startsWith("mailto:") || /\bemail\b/.test(l)) return "email";
  if (h.startsWith("tel:") || /\bphone\b/.test(l)) return "phone";
  if (h.includes("linkedin.com") || /\blinkedin\b/.test(l)) return "linkedin";
  if (h.includes("github.com") || /\bgithub\b/.test(l)) return /\brepo|source\b/.test(l) ? "repository" : "github";
  if (h.includes("gitlab.com") || /\bgitlab\b/.test(l)) return "gitlab";
  if (h.includes("leetcode.com") || /\bleetcode\b/.test(l)) return "leetcode";
  if (h.includes("hackerrank.com") || /\bhackerrank\b/.test(l)) return "hackerrank";
  if (h.includes("codeforces.com") || /\bcodeforces\b/.test(l)) return "codeforces";
  if (/\bcertif|credential|coursera|udemy|credly|edx\b/.test(`${l} ${h}`)) return "certificate";
  if (/\bdemo|live|preview\b/.test(l)) return "demo";
  if (/\brepo|repository|source\b/.test(l)) return "repository";
  if (/\bportfolio\b/.test(l)) return "portfolio";
  if (/\bwebsite|site|blog\b/.test(l)) return "website";
  return h ? "link" : "text";
}

function buildLinkMetadata({ label, displayText, url, type, occurrence = 0 }) {
  const normalized = normalizeHref(url) || (isSafeHref(url) ? String(url).trim() : null);
  if (!normalized) return null;
  const resolvedLabel = String(label || displayText || normalized).trim();
  const resolvedDisplay = String(displayText || resolvedLabel).trim();
  return {
    label: resolvedLabel,
    type: type || classifyLinkType(normalized, resolvedLabel),
    displayText: resolvedDisplay,
    url: normalized,
    href: normalized,
    occurrence: Number.isInteger(occurrence) ? occurrence : 0,
  };
}

/** Every text leaf that can carry a link, with a stable id. Contact items are separate. */
function collectLeaves(profile) {
  const leaves = [];
  const add = (leaf, owner) => { if (leaf && typeof leaf.text === "string") leaves.push({ leaf, owner }); };
  for (const e of profile.education || []) for (const l of e.lines || []) add(l, e.id);
  for (const list of [profile.experience || [], profile.projects || []]) {
    for (const e of list) {
      for (const h of e.headerLines || []) add(h, e.id);
      if (e.tech) add(e.tech, e.id);
      for (const b of e.bullets || []) add(b, e.id);
    }
  }
  for (const c of profile.certifications || []) add(c, c.id);
  for (const a of profile.achievements || []) add(a, a.id);
  for (const s of profile.extraSections || []) for (const l of s.lines || []) add(l, s.id);
  if (profile.summary) add(profile.summary, profile.summary.id);
  return leaves;
}

const isContactHref = (href) => /^(?:mailto:|tel:)/i.test(href || "");
const readingOrder = (a, b) => (a.page || 1) - (b.page || 1) || (b.rect?.[3] ?? 0) - (a.rect?.[3] ?? 0) || (a.rect?.[0] ?? 0) - (b.rect?.[0] ?? 0);

/** Strip leading/trailing separator bleed from PDF/DOCX extracted labels without touching leading '/' in handles like '/in/name'. */
function cleanExtractedLabel(raw) {
  return String(raw || "").replace(/^[\s|,:;•·▪●\-–—]+|[\s|,:;•·▪●\-–—]+$/g, "").trim();
}

/** Match an annotation to a contact item, supporting both whole items and prefixed handles ("Portfolio: domain.dev", "LinkedIn: /in/handle"). */
function matchContactAnnotation(contacts, ann, visible) {
  const vC = compact(visible);
  if (!vC) return null;
  const ctxC = compact(ann.context);
  const inContext = (c) => !ctxC || ctxC.includes(compact(c.text)) || compact(c.text).includes(ctxC);
  const scopedContacts = contacts.filter((c) => c.text && inContext(c));
  const pool = scopedContacts.length ? scopedContacts : (ctxC ? [] : contacts.filter((c) => c.text));
  if (!pool.length) return null;

  // 1a. Exact compact match on whole contact item
  const exact = pool.filter((c) => compact(c.text) === vC);
  if (exact.length === 1) return { contact: exact[0], mode: "whole", matchedText: exact[0].text };

  // 1b. Exact token/label match inside a prefixed contact item (e.g. "Portfolio: www.amiyakrishna.dev", "LinkedIn: /in/amiya-krishna", "GitHub: /Amiya-Krishna")
  // Requires annotation context so a bare legacy label like "GitHub" without context never attaches to "github.com/user".
  const cleanVis = cleanExtractedLabel(visible);
  const boundaryOk = (str, hit) =>
    (hit.start === 0 || !/[a-z0-9]/i.test(str[hit.start - 1])) &&
    (hit.end === str.length || !/[a-z0-9.]/i.test(str[hit.end]));
  let labelMatches = [];
  if (ctxC) {
    for (const c of pool) {
      const hits = locateLabel(c.text, cleanVis).filter((h) => boundaryOk(c.text, h));
      if (hits.length) labelMatches.push({ contact: c, hits });
    }
  }
  if (labelMatches.length > 1) {
    const annType = classifyLinkType(ann.href, "");
    const typed = labelMatches.filter(({ contact }) => classifyLinkType("", contact.text) === annType);
    if (typed.length) labelMatches = typed;
  }
  if (labelMatches.length === 1) {
    const { contact, hits } = labelMatches[0];
    const hit = hits[0];
    if (hit.start <= 1 && hit.end >= contact.text.trim().length - 1) {
      return { contact, mode: "whole", matchedText: contact.text };
    }
    return { contact, mode: "span", matchedText: hit.text, hit };
  }

  // 1c. Compact inclusion fallback (only when context is present and labelMatches had 0 hits)
  const compactMatches = ctxC ? pool.filter((c) => compact(c.text).includes(vC) && vC.length >= 4) : [];
  if (compactMatches.length === 1) {
    return { contact: compactMatches[0], mode: "whole", matchedText: compactMatches[0].text };
  }

  // 1d. Reverse inclusion or exact normalized URI match for contact URIs (mailto:/tel:)
  if (isContactHref(ann.href)) {
    const partial = pool.filter((c) => compact(c.text) && vC.includes(compact(c.text)));
    if (partial.length === 1) return { contact: partial[0], mode: "whole", matchedText: partial[0].text };
    const normAnn = normalizeHref(ann.href);
    const byUri = normAnn ? pool.filter((c) => normalizeHref(c.text, c.type) === normAnn) : [];
    if (byUri.length === 1) return { contact: byUri[0], mode: "whole", matchedText: byUri[0].text };
  }

  return null;
}

/** Try to resolve the actual label text inside a body leaf when PDF rect slightly bled into surrounding words/punctuation. */
function resolveBodyLabel(leafText, rawLabel) {
  if (locateLabel(leafText, rawLabel).length) return rawLabel;
  const cleaned = cleanExtractedLabel(rawLabel);
  if (cleaned && locateLabel(leafText, cleaned).length) return cleaned;
  // Suffix match against known labels when rect bled onto the preceding word (e.g. "ApplicationGitHub")
  for (const known of KNOWN_LABELS) {
    if (cleaned.toLowerCase().endsWith(known.toLowerCase()) && locateLabel(leafText, known).length) {
      return known;
    }
  }
  return null;
}

/**
 * Mutates `profile`: sets `links: [{label, type, displayText, url, occurrence, href}]`
 * on the leaf each annotation belongs to and `href`/`links` on matching contact items.
 * Returns/sets `profile.linkReport` describing what could not be bound.
 */
function bindLinks(profile, annotations) {
  const report = { bound: 0, unbound: [], ambiguous: [], unlinkedLabels: [] };
  const list = (annotations || []).filter((a) => a && isSafeHref(a.href));
  const contacts = profile.personalInfo?.contactItems || [];
  const leaves = collectLeaves(profile);
  const perLeaf = new Map(); // leaf object -> [{ann, label}]

  for (const ann of [...list].sort(readingOrder)) {
    const href = normalizeHref(ann.href) || ann.href;
    const visible = ann.text || ann.label || "";
    const ctxC = compact(ann.context);

    // 1. Contact line matching
    // Skip contact matching when the annotation's context clearly belongs to a body leaf
    // (e.g. a certification bullet mentioning "LeetCode" when the header also has a "LeetCode" item).
    const rawLabel = ann.label || visible;
    const bodyOwnsContext = Boolean(
      ctxC &&
      !isContactHref(ann.href) &&
      leaves.some(({ leaf }) => compact(leaf.text).includes(ctxC) && resolveBodyLabel(leaf.text, rawLabel))
    );
    const contactMatch = bodyOwnsContext ? null : matchContactAnnotation(contacts, ann, visible);
    if (contactMatch) {
      const { contact, mode, matchedText, hit } = contactMatch;
      const linkType = classifyLinkType(href, `${contact.text} ${matchedText}`);
      if (mode === "whole") {
        if (contact.href && contact.href !== href) {
          report.ambiguous.push({ label: visible, href, reason: "contact item already has another destination" });
        } else {
          contact.href = href;
          contact.url = href;
          contact.linkType = linkType;
          report.bound += 1;
        }
      } else {
        contact.links = contact.links || [];
        // Occurrence within this single contact item derived from the matched span offset.
        const hitsInItem = locateLabel(contact.text, matchedText);
        const exactIdx = hit ? hitsInItem.findIndex((h) => h.start === hit.start) : -1;
        const occ = exactIdx >= 0 ? exactIdx : Math.min(Number.isInteger(ann.occurrence) ? ann.occurrence : 0, Math.max(0, hitsInItem.length - 1));
        const already = contact.links.find((l) => compact(l.label) === compact(matchedText) && (l.occurrence || 0) === occ);
        if (already && already.href !== href) {
          report.ambiguous.push({ label: visible, href, reason: "contact sub-link already has another destination" });
        } else if (!already) {
          const meta = buildLinkMetadata({ label: matchedText, displayText: matchedText, url: href, type: linkType, occurrence: occ });
          if (meta) {
            contact.links.push(meta);
            if (!contact.linkType) contact.linkType = linkType;
            report.bound += 1;
          }
        }
      }
      continue;
    }

    // 2. Body text: candidate leaves must contain the label AND the source line.
    const withLabel = [];
    for (const entry of leaves) {
      const resolvedLabel = resolveBodyLabel(entry.leaf.text, rawLabel);
      if (resolvedLabel) withLabel.push({ ...entry, resolvedLabel });
    }
    let candidates = ctxC ? withLabel.filter(({ leaf }) => compact(leaf.text).includes(ctxC)) : [];
    if (!candidates.length && withLabel.length === 1 && !ctxC) {
      // Only if there is no context at all and a unique leaf carries a full URL label
      if (/^https?:\/\//i.test(rawLabel)) candidates = withLabel;
    }
    if (candidates.length > 1) {
      const exact = candidates.filter(({ leaf }) => compact(leaf.text) === ctxC);
      if (exact.length) candidates = exact;
    }
    if (candidates.length === 1) {
      const { leaf, resolvedLabel } = candidates[0];
      if (!perLeaf.has(leaf)) perLeaf.set(leaf, []);
      perLeaf.get(leaf).push({ ann: { ...ann, href }, label: resolvedLabel });
    } else {
      (candidates.length ? report.ambiguous : report.unbound).push({
        label: rawLabel,
        href,
        context: String(ann.context || "").slice(0, 120),
        reason: candidates.length ? `matches ${candidates.length} entries` : "no profile text carries this label",
      });
    }
  }

  for (const [leaf, items] of perLeaf) {
    const leafC = compact(leaf.text);
    const links = [];
    const taken = new Set();
    for (const { ann, label } of items) {
      const matches = locateLabel(leaf.text, label);
      const lineAt = ann.context ? leafC.indexOf(compact(ann.context)) : -1;
      const before = lineAt > 0 ? matches.filter((m) => compact(leaf.text.slice(0, m.start)).length < lineAt).length : 0;
      const k = before + (Number.isInteger(ann.occurrence) ? ann.occurrence : 0);
      if (k >= matches.length) { report.unbound.push({ label, href: ann.href, reason: "label occurs fewer times than links" }); continue; }
      const claim = `${label.toLowerCase().replace(/\s+/g, "")}#${k}`;
      if (taken.has(claim)) { report.ambiguous.push({ label, href: ann.href, reason: "two links claim the same label occurrence" }); continue; }
      taken.add(claim);
      const meta = buildLinkMetadata({
        label: matches[k].text,
        displayText: matches[k].text,
        url: ann.href,
        type: classifyLinkType(ann.href, matches[k].text),
        occurrence: k,
      });
      if (meta) {
        links.push(meta);
        report.bound += 1;
      }
    }
    if (links.length) leaf.links = links;
  }

  // Visible link labels that never received metadata stay plain text (never guessed).
  for (const { leaf } of collectLeaves(profile)) {
    if (/\.b\d+$/.test(leaf.id || "")) continue; // prose mentions inside bullets are not link labels
    for (const name of REPORTED_LABELS) {
      const key = name.toLowerCase().replace(/\s+/g, "");
      const have = (leaf.links || []).filter((l) => l.label.toLowerCase().replace(/\s+/g, "") === key).length;
      const found = locateLabel(leaf.text, name).length;
      if (found > have) report.unlinkedLabels.push({ leafId: leaf.id, label: name, missing: found - have });
    }
  }
  profile.linkReport = report;
  return report;
}

/**
 * Legacy profiles (saved before leaf binding existed) only hold the flat
 * `linkAnnotations`. Bind them once, deterministically, on a copy. Profiles
 * that are already bound, or have no annotations, are returned untouched.
 */
function ensureLinksBound(profile) {
  if (!profile || profile.linkReport || !Array.isArray(profile.linkAnnotations) || !profile.linkAnnotations.length) return profile;
  const copy = JSON.parse(JSON.stringify(profile));
  bindLinks(copy, copy.linkAnnotations);
  return copy;
}

/**
 * Resolves all hyperlink spans inside any text block (for PDF, DOCX, and HTML).
 * Combines leaf-bound structured links with any explicit URLs embedded in text,
 * without ever fabricating missing URLs or overlapping spans.
 */
function resolveTextLinkSpans(text, links = []) {
  const str = String(text || "");
  const spans = [];

  for (const l of links || []) {
    const href = normalizeHref(l?.href || l?.url) || (isSafeHref(l?.href || l?.url) ? String(l.href || l.url).trim() : null);
    if (!href) continue;
    let m = null;
    if (
      Number.isInteger(l.start) &&
      Number.isInteger(l.end) &&
      l.start >= 0 &&
      l.end <= str.length &&
      l.end > l.start &&
      (!l.displayText || str.slice(l.start, l.end) === l.displayText)
    ) {
      m = { start: l.start, end: l.end, text: str.slice(l.start, l.end) };
    } else {
      const matches = locateLabel(str, l.label);
      m = matches[Number.isInteger(l.occurrence) ? l.occurrence : 0] || matches[0];
    }
    if (m) {
      const isRawUrl = /^https?:\/\/|^www\./i.test(m.text);
      spans.push({
        start: m.start,
        end: m.end,
        label: m.text,
        displayText: m.text,
        href,
        url: href,
        type: l.type || classifyLinkType(href, m.text),
        arrow: !isRawUrl,
        bound: true,
      });
    }
  }

  // Detect explicit URLs written inline in text (http(s)://..., www...., or well-known profile domains)
  const inlineUrlRe = /(?:https?:\/\/[^\s|,;<>()[\]"']+|\b(?:www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+|(?:linkedin\.com\/(?:in|company)|github\.com|gitlab\.com|bitbucket\.org|leetcode\.com\/(?:u)?|hackerrank\.com|codeforces\.com\/profile|kaggle\.com|behance\.net|dribbble\.com)\/[^\s|,;<>()[\]"']+))/gi;
  for (const m of str.matchAll(inlineUrlRe)) {
    const raw = m[0].replace(/[.,;:!?]+$/, "");
    if (!raw) continue;
    const href = normalizeHref(raw);
    if (!href) continue;
    spans.push({
      start: m.index,
      end: m.index + raw.length,
      label: raw,
      displayText: raw,
      href,
      url: href,
      type: classifyLinkType(href, raw),
      arrow: false,
      bound: false,
    });
  }

  spans.sort((a, b) => a.start - b.start || (b.bound ? 1 : 0) - (a.bound ? 1 : 0) || (b.arrow ? 1 : 0) - (a.arrow ? 1 : 0) || b.end - a.end);
  const out = [];
  let cursor = -1;
  for (const sp of spans) {
    if (sp.start >= cursor) {
      out.push(sp);
      cursor = sp.end;
    }
  }
  return out;
}

const CONTACT_PREFIX_RE = /^((?:Portfolio|Website|Personal Website|Web|Site|Homepage|Blog|LinkedIn|GitHub|GitLab|Bitbucket|LeetCode|HackerRank|Codeforces|Kaggle|Email|Mail|E-mail|Phone|Mobile|Tel|Cell|Resume|CV|Twitter|X)\s*:\s*)(.+)$/i;
const INLINE_EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Resolves clickable hyperlink behavior for a single contact item across PDF,
 * DOCX, and HTML, honoring the centralized `phoneEnabled` setting.
 */
function resolveContactLinks(item, { phoneEnabled = true } = {}) {
  if (!item || !item.text) return { mode: "plain", spans: [], href: null, type: "text" };
  const text = String(item.text);
  const isPhone = item.type === "phone" || /^tel:/i.test(item.href || "");

  if (isPhone && !phoneEnabled) {
    return { mode: "plain", spans: [], href: null, type: "phone" };
  }

  // If the item carries bound sub-spans (e.g. "Portfolio: www.amiyakrishna.dev"), link only those spans.
  if (Array.isArray(item.links) && item.links.length) {
    const spans = resolveTextLinkSpans(text, item.links).map((s) => ({ ...s, arrow: false }));
    if (spans.length) {
      return { mode: "spans", spans, href: null, type: item.linkType || spans[0].type };
    }
    const prefixFallback = text.match(CONTACT_PREFIX_RE);
    const firstHref = item.links
      .map((l) => normalizeHref(l?.href || l?.url) || (isSafeHref(l?.href || l?.url) ? String(l.href || l.url).trim() : null))
      .find(Boolean);
    if (prefixFallback && firstHref) {
      const target = prefixFallback[2].trim();
      const start = text.indexOf(target, prefixFallback[1].length);
      return {
        mode: "spans",
        spans: [{
          start,
          end: start + target.length,
          label: target,
          displayText: target,
          href: firstHref,
          url: firstHref,
          type: classifyLinkType(firstHref, text),
          arrow: false,
        }],
        href: null,
        type: item.linkType || classifyLinkType(firstHref, text),
      };
    }
  }

  // Explicit href bound from uploaded PDF/DOCX wins
  if (isSafeHref(item.href)) {
    const href = normalizeHref(item.href, item.type) || item.href;
    if (/^tel:/i.test(href) && !phoneEnabled) {
      return { mode: "plain", spans: [], href: null, type: "phone" };
    }
    return { mode: "whole", spans: [], href, type: item.linkType || classifyLinkType(href, text) };
  }

  // Prefixed contact item in plain/pasted text with an actual domain (e.g. "Portfolio: www.amiyakrishna.dev", "GitHub: github.com/user")
  const prefixMatch = text.match(CONTACT_PREFIX_RE);
  if (prefixMatch) {
    const target = prefixMatch[2].trim();
    const hint = /^(?:e-?mail|mail)/i.test(prefixMatch[1]) ? "email" : /^(?:phone|mobile|tel|cell)/i.test(prefixMatch[1]) ? "phone" : null;
    if (hint === "phone" && !phoneEnabled) return { mode: "plain", spans: [], href: null, type: "phone" };
    const uri = normalizeHref(target, hint);
    if (uri) {
      const start = text.indexOf(target, prefixMatch[1].length);
      return {
        mode: "spans",
        spans: [{
          start,
          end: start + target.length,
          label: target,
          displayText: target,
          href: uri,
          url: uri,
          type: classifyLinkType(uri, text),
          arrow: false,
        }],
        href: null,
        type: classifyLinkType(uri, text),
      };
    }
  }

  // Whole-item safe URI normalization (email, phone when enabled, full domain URL)
  const uri = normalizeHref(text, item.type);
  if (uri) {
    if (/^tel:/i.test(uri) && !phoneEnabled) {
      return { mode: "plain", spans: [], href: null, type: "phone" };
    }
    return { mode: "whole", spans: [], href: uri, type: item.linkType || classifyLinkType(uri, text) };
  }

  // Fallback: resolve inline URLs or email addresses embedded inside a composite contact item
  const inlineSpans = resolveTextLinkSpans(text, []);
  for (const m of text.matchAll(INLINE_EMAIL_RE)) {
    const addr = m[0];
    const mailHref = normalizeHref(addr, "email");
    if (mailHref && !inlineSpans.some((s) => m.index < s.end && m.index + addr.length > s.start)) {
      inlineSpans.push({
        start: m.index,
        end: m.index + addr.length,
        label: addr,
        displayText: addr,
        href: mailHref,
        url: mailHref,
        type: "email",
        arrow: false,
      });
    }
  }
  inlineSpans.sort((a, b) => a.start - b.start);
  if (inlineSpans.length) {
    return { mode: "spans", spans: inlineSpans, href: null, type: item.linkType || inlineSpans[0].type };
  }

  return { mode: "plain", spans: [], href: null, type: item.type || "text" };
}

module.exports = {
  bindLinks,
  ensureLinksBound,
  locateLabel,
  compact,
  KNOWN_LABELS,
  isSafeHref,
  isWebsiteDomain,
  hasWebUrl,
  normalizeHref,
  classifyLinkType,
  buildLinkMetadata,
  resolveTextLinkSpans,
  resolveContactLinks,
};
