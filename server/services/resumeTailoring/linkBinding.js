// Binds hyperlink destinations found in an uploaded resume PDF to the profile
// leaf (header line, bullet, certification, contact item, ...) whose visible
// text carried them. Leaves already own stable ids ("prj2.h1", "exp1.h1",
// "crt1", ...) and tailoring only ever permutes whole entries or rewrites
// bullet/summary/skill text, so a link stored ON its leaf travels with that
// leaf through sorting, filtering and rewording. Nothing here looks at array
// positions or render order, and no destination is ever guessed: a link that
// cannot be tied to exactly one leaf is reported, never attached.

const KNOWN_LABELS = ["Live Demo", "GitHub", "Certificate", "LeetCode"];
const REPORTED_LABELS = ["Live Demo", "GitHub", "Certificate"];
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const compact = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Case-insensitive, whitespace-tolerant matches of `label` inside `text`. */
function locateLabel(text, label) {
  const tokens = String(label || "").trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const re = new RegExp(tokens.map(escapeRe).join("\\s*"), "gi");
  return [...String(text).matchAll(re)].map((m) => ({ start: m.index, end: m.index + m[0].length, text: m[0] }));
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

/**
 * Mutates `profile`: sets `links: [{label, occurrence, href}]` on the leaf each
 * annotation belongs to and `href` on matching contact items. Returns/sets
 * `profile.linkReport` describing what could not be bound.
 */
function bindLinks(profile, annotations) {
  const report = { bound: 0, unbound: [], ambiguous: [], unlinkedLabels: [] };
  const list = (annotations || []).filter((a) => a && /^(?:https?:\/\/|mailto:|tel:)/i.test(a.href || ""));
  const contacts = profile.personalInfo?.contactItems || [];
  const leaves = collectLeaves(profile);
  const perLeaf = new Map(); // leaf object -> [{ann, label}]

  for (const ann of [...list].sort(readingOrder)) {
    const visible = ann.text || ann.label || "";
    const vC = compact(visible);

    // 1. contact line: the visible text IS the contact item's text.
    const contact = vC && contacts.filter((c) => c.text && compact(c.text) === vC);
    if (contact && contact.length === 1) {
      if (contact[0].href && contact[0].href !== ann.href) report.ambiguous.push({ label: visible, href: ann.href, reason: "contact item already has another destination" });
      else { contact[0].href = ann.href; report.bound += 1; }
      continue;
    }
    if (isContactHref(ann.href) && vC) {
      const partial = contacts.filter((c) => compact(c.text) && vC.includes(compact(c.text)));
      if (partial.length === 1) { partial[0].href = ann.href; report.bound += 1; continue; }
    }

    // 2. body text: candidate leaves must contain the label AND the source line.
    const label = ann.label || visible;
    const ctxC = compact(ann.context);
    const withLabel = leaves.filter(({ leaf }) => locateLabel(leaf.text, label).length);
    let candidates = ctxC ? withLabel.filter(({ leaf }) => compact(leaf.text).includes(ctxC)) : [];
    if (candidates.length > 1) {
      const exact = candidates.filter(({ leaf }) => compact(leaf.text) === ctxC);
      if (exact.length) candidates = exact;
    }
    if (candidates.length === 1) {
      const { leaf } = candidates[0];
      if (!perLeaf.has(leaf)) perLeaf.set(leaf, []);
      perLeaf.get(leaf).push({ ann, label });
    } else {
      (candidates.length ? report.ambiguous : report.unbound).push({
        label, href: ann.href, context: String(ann.context || "").slice(0, 120),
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
      // The label's index inside the leaf = matches that sit before the PDF line
      // the link was on + its position within that line. This distinguishes a
      // trailing "LeetCode" link from the word "LeetCode" earlier in the sentence.
      const lineAt = ann.context ? leafC.indexOf(compact(ann.context)) : -1;
      const before = lineAt > 0 ? matches.filter((m) => compact(leaf.text.slice(0, m.start)).length < lineAt).length : 0;
      const k = before + (Number.isInteger(ann.occurrence) ? ann.occurrence : 0);
      if (k >= matches.length) { report.unbound.push({ label, href: ann.href, reason: "label occurs fewer times than links" }); continue; }
      const claim = `${label.toLowerCase().replace(/\s+/g, "")}#${k}`;
      if (taken.has(claim)) { report.ambiguous.push({ label, href: ann.href, reason: "two links claim the same label occurrence" }); continue; }
      taken.add(claim);
      links.push({ label: matches[k].text, occurrence: k, href: ann.href });
      report.bound += 1;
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

module.exports = { bindLinks, ensureLinksBound, locateLabel, compact, KNOWN_LABELS };
