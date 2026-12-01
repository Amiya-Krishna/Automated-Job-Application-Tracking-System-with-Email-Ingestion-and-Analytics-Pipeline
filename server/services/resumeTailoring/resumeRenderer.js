// Renders a ResumeProfile to plain text / Markdown / HTML / DOCX / PDF.
// Layout is deliberately a clean single column with standard headings and
// real bullets: that is what ATS parsers read best. Rendering only ever
// prints what is in the profile; it has no way to add content.

const EXPORT_FORMATS = {
  txt: { mime: "text/plain; charset=utf-8", ext: "txt" },
  md: { mime: "text/markdown; charset=utf-8", ext: "md" },
  html: { mime: "text/html; charset=utf-8", ext: "html" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx" },
  pdf: { mime: "application/pdf", ext: "pdf" },
};

const { RESUME_FORMAT_CONFIG } = require("./constants");
const {
  ensureLinksBound,
  resolveTextLinkSpans,
  resolveContactLinks,
} = require("./linkBinding");
const { iconTypeFor, drawContactIcon, svgContactIcon } = require("./contactIcons");

const BULLET_PREFIX = /^\s*(?:[•●▪◦‣∙·▸►➢➤✓✔■□○*]|[-–—](?=\s)|\d{1,2}[.)](?=\s))\s*/;

const LINK_COLOR = RESUME_FORMAT_CONFIG.linkColor;
const LINK_COLOR_HEX = RESUME_FORMAT_CONFIG.linkColorHex;
const INK = RESUME_FORMAT_CONFIG.inkColor;
const SUBTLE = RESUME_FORMAT_CONFIG.subtleColor;
const MUTED = RESUME_FORMAT_CONFIG.mutedColor;
const ACCENT = RESUME_FORMAT_CONFIG.accentColor;

function isPhoneLinksEnabled(format, opts = {}) {
  if (typeof opts.phoneLinks === "boolean") return opts.phoneLinks;
  const cfg = RESUME_FORMAT_CONFIG.phoneLinks;
  if (!cfg?.enabled) return false;
  if (format && typeof cfg[format] === "boolean") return cfg[format];
  return true;
}

/** Profile -> ordered list of typed blocks; every exporter walks this. */
function toBlocks(p) {
  const B = [];
  // `links` are the destinations stored ON the leaf (see linkBinding.js), so a
  // link can only ever be printed with the leaf that owns it.
  const push = (type, text, links) => {
    if (text && String(text).trim()) B.push({ type, text: String(text).trim(), ...(links?.length ? { links } : {}) });
  };
  const info = p.personalInfo || {};
  push("name", info.name);
  for (const l of info.otherLines || []) push("subtitle", l);
  const contactItems = (info.contactItems || []).filter((c) => c && c.text);
  const contact = contactItems.map((c) => c.text).join(" | ");
  if (contact) B.push({ type: "contact", text: contact, items: contactItems });

  const titles = p.sectionTitles || {};
  for (const key of p.sectionOrder || []) {
    if (key === "summary" && p.summary?.text) { push("heading", titles.summary || "Summary"); push("text", p.summary.text, p.summary.links); }
    else if (key === "education" && p.education?.length) {
      push("heading", titles.education || "Education");
      p.education.forEach((e, i) => {
        (e.lines || []).forEach((l, li) => push(li === 0 ? "entryHeader" : "line", l.text, l.links));
        if (i < p.education.length - 1) B.push({ type: "gap", text: "" });
      });
    } else if ((key === "experience" || key === "projects") && p[key]?.length) {
      push("heading", titles[key] || (key === "experience" ? "Experience" : "Projects"));
      for (const e of p[key]) {
        (e.headerLines || []).forEach((h, i) => push(i === 0 ? "entryHeader" : "line", h.text, h.links));
        if (e.tech) push("tech", e.tech.text, e.tech.links);
        (e.bullets || []).forEach((b) => push("bullet", b.text, b.links));
      }
    } else if (key === "skills" && p.skills?.length) {
      push("heading", titles.skills || "Skills");
      for (const g of p.skills) push("skillLine", `${g.category ? `${g.category}: ` : ""}${(g.items || []).map((i) => i.text).join(", ")}`);
    } else if ((key === "certifications" || key === "achievements") && p[key]?.length) {
      push("heading", titles[key] || (key === "certifications" ? "Certifications" : "Achievements"));
      for (const c of p[key]) push("bullet", c.text, c.links);
    } else {
      const ex = (p.extraSections || []).find((s) => s.id === key);
      if (ex && ex.lines?.some((l) => String(l?.text || "").trim())) {
        push("heading", ex.title);
        ex.lines.forEach((l) => {
          const t = String(l.text || "").trim();
          if (!t) return;
          if (BULLET_PREFIX.test(t)) push("bullet", t.replace(BULLET_PREFIX, "").trim(), l.links);
          else push("line", t, l.links);
        });
      }
    }
  }
  return B;
}

function toText(p) {
  return toBlocks(p).map((b) => {
    switch (b.type) {
      case "name": return `${b.text}`;
      case "heading": return `\n${b.text.toUpperCase()}`;
      case "bullet": return `• ${b.text}`;
      case "gap": return "";
      default: return b.text;
    }
  }).join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function toMarkdown(p) {
  return toBlocks(p).map((b) => {
    switch (b.type) {
      case "name": return `# ${b.text}`;
      case "heading": return `\n## ${b.text}`;
      case "entryHeader": return `\n**${b.text}**`;
      case "bullet": return `- ${b.text}`;
      case "gap": return "";
      default: return b.text;
    }
  }).join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const anchorAttrs = (href) => (/^https?:\/\//i.test(String(href || "")) ? ' target="_blank" rel="noopener noreferrer"' : "");

function renderHtmlTextWithLinks(text, links) {
  const str = String(text || "");
  const spans = resolveTextLinkSpans(str, links);
  if (!spans.length) return esc(str);
  let out = "";
  let pos = 0;
  for (const sp of spans) {
    if (sp.start > pos) out += esc(str.slice(pos, sp.start));
    out += `<a href="${esc(sp.href)}"${anchorAttrs(sp.href)}>${esc(sp.displayText)}</a>`;
    pos = sp.end;
  }
  if (pos < str.length) out += esc(str.slice(pos));
  return out;
}

function renderHtmlContact(b, phoneEnabled) {
  const items = b.items || String(b.text).split(" | ").map((text) => ({ text, type: "text" }));
  return items.map((item) => {
    const resolved = resolveContactLinks(item, { phoneEnabled });
    const icon = iconTypeFor(item, resolved);
    const isLinked = resolved.mode === "whole" || (resolved.mode === "spans" && resolved.spans?.length > 0);
    const svg = icon
      ? svgContactIcon(icon, {
          className: resolved.mode === "spans" && isLinked ? "contact-icon contact-icon--linked" : "contact-icon",
        })
      : "";
    if (resolved.mode === "whole") {
      return `<span class="contact-item"><a class="contact-link" href="${esc(resolved.href)}"${anchorAttrs(resolved.href)}>${svg}<span>${esc(item.text)}</span></a></span>`;
    }
    if (resolved.mode === "spans") {
      return `<span class="contact-item">${svg}<span>${renderHtmlTextWithLinks(item.text, resolved.spans)}</span></span>`;
    }
    return `<span class="contact-item">${svg}<span>${esc(item.text)}</span></span>`;
  }).join('<span class="contact-sep" aria-hidden="true">|</span>');
}

function toHtml(profile, { title, phoneLinks } = {}) {
  const p = ensureLinksBound(profile);
  const phoneEnabled = isPhoneLinksEnabled("html", { phoneLinks });
  const blocks = toBlocks(p);
  let html = "";
  let inList = false;
  const closeList = () => { if (inList) { html += "</ul>\n"; inList = false; } };
  for (const b of blocks) {
    if (b.type !== "bullet") closeList();
    if (b.type === "name") html += `<h1>${esc(b.text)}</h1>\n`;
    else if (b.type === "subtitle") html += `<p class="subtitle"><strong>${esc(b.text)}</strong></p>\n`;
    else if (b.type === "contact") html += `<p class="contact">${renderHtmlContact(b, phoneEnabled)}</p>\n`;
    else if (b.type === "heading") html += `<h2>${esc(b.text)}</h2>\n`;
    else if (b.type === "entryHeader") {
      const { left, date } = splitTrailingDate(b.text);
      if (date) html += `<p class="entry"><strong>${renderHtmlTextWithLinks(left, b.links)}</strong><span class="date">${esc(date)}</span></p>\n`;
      else html += `<p class="entry"><strong>${renderHtmlTextWithLinks(b.text, b.links)}</strong></p>\n`;
    } else if (b.type === "tech") html += `<p class="tech">${renderHtmlTextWithLinks(b.text, b.links)}</p>\n`;
    else if (b.type === "skillLine") {
      const m = b.text.match(/^([^:]{2,35}):\s+(.+)$/);
      if (m) html += `<p class="skill"><strong>${esc(m[1])}:</strong> ${esc(m[2])}</p>\n`;
      else html += `<p class="skill">${esc(b.text)}</p>\n`;
    } else if (b.type === "bullet") {
      if (!inList) { html += "<ul>\n"; inList = true; }
      html += `<li>${renderHtmlTextWithLinks(b.text, b.links)}</li>\n`;
    } else if (b.type === "gap") html += "";
    else html += `<p>${renderHtmlTextWithLinks(b.text, b.links)}</p>\n`;
  }
  closeList();
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title || p.personalInfo?.name || "Resume")}</title>
<style>
body{font-family:${RESUME_FORMAT_CONFIG.fonts.html};font-size:10pt;line-height:1.35;color:${INK};max-width:780px;margin:28px auto;padding:0 20px}
h1{font-size:20pt;text-align:center;margin:0 0 3px;color:${INK}}
.subtitle{text-align:center;color:${SUBTLE};font-size:10.5pt;margin:0 0 3px}
.contact{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:3px 0;text-align:center;color:${MUTED};font-size:9.5pt;margin:0 0 8px}
.contact-item{display:inline-flex;align-items:center;gap:4px;max-width:100%}
.contact-link{display:inline-flex;align-items:center;gap:4px;max-width:100%;overflow-wrap:anywhere}
.contact-icon{width:.9em;height:.9em;flex:0 0 auto;display:inline-block}
.contact-icon--linked{color:${LINK_COLOR}}
.contact-sep{margin:0 6px;color:${MUTED}}
h2{font-size:11.5pt;color:${ACCENT};border-bottom:1px solid ${ACCENT};margin:12px 0 5px;padding-bottom:2px;text-transform:uppercase;letter-spacing:.3px}
p{margin:2px 0}
.entry{display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-top:6px}
.date{color:${MUTED};font-size:9.5pt;white-space:nowrap}
.tech{color:${MUTED};font-style:italic;font-size:9.2pt;margin:1px 0 3px}
ul{margin:2px 0 5px 18px;padding:0}
li{margin:1.5px 0;text-align:justify}
a{color:${LINK_COLOR};font-weight:400;text-decoration:none}
a:hover{text-decoration:underline}
@media (max-width:600px){body{padding:0 14px}.entry{flex-wrap:wrap;gap:2px 8px}}
@media print{body{margin:0;max-width:none}}
</style></head><body>
${html}</body></html>
`;
}

// ---- Shared Layout & Date Parsing ------------------------------------------
const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?";
const DATE_TAIL = new RegExp(
  `^(.*?)[\\s|,\\u2013\\u2014-]*((?:${MONTH}\\s+)?\\d{4}\\s*(?:[\\u2013\\u2014-]|to)\\s*(?:Present|Current|Now|Ongoing|(?:${MONTH}\\s+)?\\d{4})|(?:Expected\\s+)?${MONTH}\\s+\\d{4}|Expected\\s+(?:19|20)\\d{2}|(?:19|20)\\d{2})\\s*$`,
  "i",
);

/** "Acme Corp, Pune   Jan 2021 – Present" -> { left, date }; no trailing date -> { left: text }. */
function splitTrailingDate(text) {
  const m = String(text).match(DATE_TAIL);
  if (m && m[1].trim().length >= 2) {
    const left = m[1].trimEnd();
    return { left, date: m[2].trim(), tail: String(text).slice(left.length) };
  }
  return { left: String(text) };
}

// Progressive layout presets (A4: 595.28 x 841.89 pt).
// Presets 0..2 reflect ideal Phase 3.1 / 4.2 ATS typography & margins (19–20.5 pt name, 11–11.5 pt headings,
// 9.5–10 pt body, 0.55–0.60 in margins). Presets 3..5 tighten smoothly for dense 1-page resumes while
// keeping body >= 9.0 pt and margins >= 10 mm (28.35 pt).
const LAYOUT_PRESETS = [
  { mx: 43.2, my: 38.0, name: 20.5, subtitle: 10.5, contact: 9.5, heading: 11.5, entry: 10.5, date: 9.5, body: 10.0, sub: 9.5, lead: 1.8, secGap: 10.0, ruleGap: 4.5, entryGap: 5.5, bulletGap: 2.0, indent: 13.0 },
  { mx: 40.0, my: 34.0, name: 19.5, subtitle: 10.2, contact: 9.3, heading: 11.2, entry: 10.2, date: 9.3, body: 9.7, sub: 9.2, lead: 1.4, secGap: 8.5, ruleGap: 3.8, entryGap: 4.5, bulletGap: 1.5, indent: 12.0 },
  { mx: 39.6, my: 32.4, name: 19.0, subtitle: 10.0, contact: 9.1, heading: 11.0, entry: 10.0, date: 9.1, body: 9.5, sub: 9.0, lead: 1.0, secGap: 7.0, ruleGap: 3.2, entryGap: 3.6, bulletGap: 1.0, indent: 11.5 },
  { mx: 31.0, my: 29.8, name: 18.0, subtitle: 9.8, contact: 9.0, heading: 10.6, entry: 9.7, date: 9.0, body: 9.2, sub: 9.0, lead: 0.7, secGap: 6.0, ruleGap: 2.8, entryGap: 2.8, bulletGap: 0.7, indent: 11.0 },
  { mx: 28.35, my: 28.35, name: 16.5, subtitle: 9.4, contact: 9.0, heading: 10.2, entry: 9.3, date: 9.0, body: 9.0, sub: 9.0, lead: 0.3, secGap: 4.5, ruleGap: 2.2, entryGap: 2.0, bulletGap: 0.3, indent: 10.5 },
  { mx: 28.35, my: 28.35, name: 16.0, subtitle: 9.2, contact: 9.0, heading: 10.0, entry: 9.1, date: 9.0, body: 9.0, sub: 9.0, lead: 0.15, secGap: 3.6, ruleGap: 2.0, entryGap: 1.6, bulletGap: 0.15, indent: 10.0 },
];

// Comfortable 2-page preset when a resume genuinely requires two pages for readability.
const TWO_PAGE_PRESET = {
  mx: 40.0, my: 36.0, name: 19.5, subtitle: 10.2, contact: 9.3, heading: 11.2,
  entry: 10.2, date: 9.3, body: 9.7, sub: 9.2, lead: 1.5, secGap: 9.0,
  ruleGap: 4.0, entryGap: 5.0, bulletGap: 1.5, indent: 12.0,
};

const FIXED_PDF_DATE = new Date(0);

class ResumeLayoutError extends Error {
  constructor() {
    super("This tailored resume cannot fit on one A4 page without removing content or making it unreadable. Shorten the source content, then export again.");
    this.name = "ResumeLayoutError";
    this.status = 422;
    this.code = "resume_does_not_fit_one_page";
  }
}

// ---- PDF Renderer ----------------------------------------------------------
function renderPdf(p, T, { allowMultiPage = false, phoneEnabled = true } = {}) {
  const PDFDocument = require("pdfkit");
  return new Promise((resolve, reject) => {
    const M = { top: T.my, bottom: T.my, left: T.mx, right: T.mx };
    // bottom: 0 inside PDFKit prevents phantom empty overflow pages caused by trailing lineGap;
    // actual vertical flow and page breaks against `page.height - T.my` are managed explicitly.
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: M.top, bottom: 0, left: M.left, right: M.right },
      bufferPages: false,
      info: {
        Title: p.personalInfo?.name ? `${p.personalInfo.name} - Resume` : "Resume",
        Author: p.personalInfo?.name || "TrackTrail",
        Creator: "TrackTrail",
        CreationDate: FIXED_PDF_DATE,
        ModDate: FIXED_PDF_DATE,
      },
    });
    const chunks = [];
    let pages = 1;
    doc.on("pageAdded", () => { pages += 1; });
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve({ buffer: Buffer.concat(chunks), pages, overflowed, maxBottomY }));
    doc.on("error", reject);

    // Built-in fonts are WinAnsi (Windows-1252). Characters outside it are transliterated
    // (₹ -> "Rs.", arrows, minus signs, zero-width marks, accented Latin letters) and only
    // truly unrepresentable ones become "?", so the file stays valid and readable.
    const WINANSI = /[\u0009\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201A\u201C\u201D\u201E\u2020\u2021\u2022\u2026\u2030\u2039\u203A\u20AC\u2122]/;
    const MAP = {
      "₹": "Rs. ",
      "→": "->",
      "←": "<-",
      "↔": "<->",
      "−": "-",
      "‐": "-",
      "‑": "-",
      "‒": "-",
      "≥": ">=",
      "≤": "<=",
      "≈": "~",
      "●": "•",
      "▪": "•",
      "◦": "•",
      "■": "•",
      "▶": ">",
      "★": "*",
      "✓": "v",
      "✔": "v",
      "\u200B": "",
      "\u200C": "",
      "\u200D": "",
      "\uFEFF": "",
      "\u00A0": " ",
      "\u202F": " ",
      "ł": "l",
      "Ł": "L",
      "đ": "d",
      "Đ": "D",
      "ı": "i",
    };
    const safe = (s) => Array.from(String(s)).map((ch) => {
      if (WINANSI.test(ch)) return ch;
      if (MAP[ch] !== undefined) return MAP[ch];
      const base = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      return base && WINANSI.test(base) ? base : "?";
    }).join("");

    const W = doc.page.width - M.left - M.right;
    const bottomLimit = doc.page.height - M.bottom;
    let maxBottomY = M.top;
    let overflowed = false;
    const track = (yVal) => {
      if (yVal > maxBottomY) maxBottomY = yVal;
      if (!allowMultiPage && maxBottomY > bottomLimit) overflowed = true;
    };
    const nextPage = () => {
      doc.addPage({ size: "A4", margins: { top: M.top, bottom: 0, left: M.left, right: M.right } });
      doc.x = M.left;
      doc.y = M.top;
    };
    const ensureSpace = (needed) => {
      if (allowMultiPage && doc.y > M.top + 8 && doc.y + needed > bottomLimit) {
        nextPage();
        return true;
      }
      return false;
    };

    const FONT_REG = RESUME_FORMAT_CONFIG.fonts.pdf;
    const FONT_BOLD = RESUME_FORMAT_CONFIG.fonts.pdfBold;
    const FONT_ITAL = RESUME_FORMAT_CONFIG.fonts.pdfItalic;

    const font = (f, size, color) => doc.font(f).fontSize(size).fillColor(color);
    const textH = (t, width, opts = {}) => doc.heightOfString(safe(t), { width, ...opts });
    const gap = (pts) => { doc.y += pts; };

    const blocks = toBlocks(p);

    // ---- inline text with links ------------------------------------------
    const ARROW_GAP = 0.13; // fractions of the font size
    const ARROW_SIZE = 0.52;
    const toAtoms = (text, spans) => {
      const atoms = [];
      let cur = [];
      const flush = () => { if (cur.length) { atoms.push(cur); cur = []; } };
      const plain = (str) => {
        for (const part of str.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) flush(); else cur.push({ text: part });
        }
      };
      let pos = 0;
      for (const sp of spans) { plain(text.slice(pos, sp.start)); cur.push({ text: sp.displayText, link: sp }); pos = sp.end; }
      plain(text.slice(pos));
      flush();
      return atoms;
    };
    const makeMeasure = (plainFont, size) => {
      const wOf = (str, f) => { doc.font(f).fontSize(size); return doc.widthOfString(safe(str)); };
      // Links always render at normal font weight (FONT_REG), never excessively bold.
      const piece = (pc) => (pc.link
        ? wOf(pc.text, FONT_REG) + (pc.link.arrow ? size * (ARROW_GAP + ARROW_SIZE) : 0)
        : wOf(pc.text, plainFont));
      return { piece, atom: (a) => a.reduce((sum, pc) => sum + piece(pc), 0), space: wOf(" ", plainFont) };
    };
    const splitOversizedPiece = (pc, m, width) => {
      if (width === Infinity || m.piece(pc) <= width + 0.01) return [pc];
      // Split long unbroken tokens (such as long URLs with query params/fragments) at natural
      // separator boundaries first, then by character if a single segment still exceeds width.
      const parts = pc.text.split(/([/?&#=_-])/).filter(Boolean);
      const chunks = [];
      let cur = "";
      const mkPc = (txt, isLast) => (pc.link
        ? { text: txt, link: { ...pc.link, arrow: Boolean(pc.link.arrow && isLast) } }
        : { text: txt });
      const fits = (txt) => m.piece(mkPc(txt, false)) <= width - 0.5;
      for (const part of parts) {
        if (fits(cur + part)) { cur += part; continue; }
        if (cur) { chunks.push(cur); cur = ""; }
        if (fits(part)) { cur = part; continue; }
        for (const ch of Array.from(part)) {
          if (cur && !fits(cur + ch)) { chunks.push(cur); cur = ch; }
          else cur += ch;
        }
      }
      if (cur) chunks.push(cur);
      return chunks.map((txt, i) => mkPc(txt, i === chunks.length - 1));
    };
    const expandAtomsToFit = (atoms, m, width) => {
      if (width === Infinity) return atoms;
      const out = [];
      for (const a of atoms) {
        if (m.atom(a) <= width + 0.01) { out.push(a); continue; }
        for (const pc of a) {
          for (const sub of splitOversizedPiece(pc, m, width)) out.push([sub]);
        }
      }
      return out;
    };
    const layoutLines = (atoms, m, width) => {
      const fitted = expandAtomsToFit(atoms, m, width);
      const lines = [];
      let line = { atoms: [], w: 0 };
      for (const a of fitted) {
        const aw = m.atom(a);
        const add = line.atoms.length ? m.space + aw : aw;
        if (line.atoms.length && line.w + add > width + 0.01) { lines.push(line); line = { atoms: [a], w: aw }; }
        else { line.atoms.push(a); line.w += add; }
      }
      if (line.atoms.length) lines.push(line);
      return lines;
    };
    const inlineWidth = (text, links, plainFont, size) => {
      const m = makeMeasure(plainFont, size);
      return layoutLines(toAtoms(text, resolveTextLinkSpans(text, links)), m, Infinity).reduce((mx, l) => Math.max(mx, l.w), 0);
    };
    const measureLinkedHeight = (text, width, { plainFont, plainSize, lineGap = 0 }, links) => {
      const spans = resolveTextLinkSpans(text, links);
      if (!spans.length) {
        doc.font(plainFont).fontSize(plainSize);
        return textH(text, width, { lineGap });
      }
      const m = makeMeasure(plainFont, plainSize);
      const lines = layoutLines(toAtoms(text, spans), m, width);
      doc.font(plainFont).fontSize(plainSize);
      const lineH = doc.currentLineHeight(true);
      return lines.length * (lineH + lineGap);
    };
    const drawArrow = (x, baseY, size, color) => {
      const s = size * ARROW_SIZE;
      const x0 = x + 0.3, y0 = baseY - 0.4;
      doc.save().lineWidth(Math.max(0.65, size * 0.075)).lineCap("round").lineJoin("round").strokeColor(color)
        .moveTo(x0, y0).lineTo(x0 + s - 0.6, y0 - s + 0.6).stroke()
        .moveTo(x0 + s * 0.12, y0 - s + 0.6).lineTo(x0 + s - 0.6, y0 - s + 0.6).lineTo(x0 + s - 0.6, y0 - s * 0.12).stroke()
        .restore();
    };
    const writeLinkedText = (text, x, y, width, { plainFont, plainSize, plainColor, lineGap = 0, align = "left" }, links) => {
      const spans = resolveTextLinkSpans(text, links);
      if (!spans.length) {
        font(plainFont, plainSize, plainColor);
        doc.text(safe(text), x, y, { width, lineGap, align });
        return doc.y - y;
      }
      const m = makeMeasure(plainFont, plainSize);
      const lines = layoutLines(toAtoms(text, spans), m, width);
      doc.font(plainFont).fontSize(plainSize);
      const lineH = doc.currentLineHeight(true);
      const boxH = doc.currentLineHeight(false);
      doc.font(FONT_REG).fontSize(plainSize);
      const ascent = (doc._font.ascender / 1000) * plainSize;
      lines.forEach((line, li) => {
        const ly = y + li * (lineH + lineGap);
        const extra = align === "justify" && li < lines.length - 1 && line.atoms.length > 1 ? Math.max(0, (width - line.w) / (line.atoms.length - 1)) : 0;
        let cx = x;
        let run = null;
        const flushRun = () => {
          if (!run) return;
          font(plainFont, plainSize, plainColor);
          const spaces = (run.text.match(/ /g) || []).length;
          doc.text(safe(run.text), run.x, ly, { lineBreak: false, wordSpacing: extra });
          cx = run.x + doc.widthOfString(safe(run.text)) + extra * spaces;
          run = null;
        };
        line.atoms.forEach((atom, ai) => {
          if (ai) {
            if (run) run.text += " "; else cx += m.space + extra;
          }
          for (const pc of atom) {
            if (!pc.link) { if (!run) run = { x: cx, text: "" }; run.text += pc.text; continue; }
            flushRun();
            font(FONT_REG, plainSize, LINK_COLOR);
            const labelW = doc.widthOfString(safe(pc.text));
            doc.text(safe(pc.text), cx, ly, { lineBreak: false });
            let endX = cx + labelW;
            if (pc.link.arrow) {
              drawArrow(endX + plainSize * ARROW_GAP, ly + ascent, plainSize, LINK_COLOR);
              endX += plainSize * (ARROW_GAP + ARROW_SIZE);
            }
            doc.link(cx, ly, endX - cx, boxH, pc.link.href);
            cx = endX;
          }
        });
        flushRun();
      });
      doc.x = x;
      doc.y = y + lines.length * (lineH + lineGap);
      return doc.y - y;
    };

    const estimateBlockH = (idx) => {
      const bk = blocks[idx];
      if (!bk) return 0;
      if (bk.type === "heading") {
        doc.font(FONT_BOLD).fontSize(T.heading);
        return doc.currentLineHeight(false) + 2.3 + T.ruleGap;
      }
      if (bk.type === "entryHeader") {
        const { left, date } = splitTrailingDate(bk.text);
        if (date) {
          doc.font(FONT_REG).fontSize(T.date);
          const dateW = doc.widthOfString(safe(date)) + 1;
          if (dateW < W * 0.45) {
            const leftW = W - dateW - 6;
            const minReadable = 9.0;
            const entrySize = inlineWidth(left, bk.links, FONT_BOLD, T.entry) <= leftW ? T.entry : inlineWidth(left, bk.links, FONT_BOLD, minReadable) <= leftW ? minReadable : T.entry;
            return Math.max(measureLinkedHeight(left, leftW, { plainFont: FONT_BOLD, plainSize: entrySize, lineGap: 0.4 }, bk.links), doc.font(FONT_REG).fontSize(T.date).currentLineHeight(false)) + 1;
          }
        }
        return measureLinkedHeight(bk.text, W, { plainFont: FONT_BOLD, plainSize: T.entry, lineGap: 0.4 }, bk.links) + 1;
      }
      if (bk.type === "tech") return measureLinkedHeight(bk.text, W, { plainFont: FONT_ITAL, plainSize: T.sub, lineGap: T.lead }, bk.links) + T.bulletGap;
      if (bk.type === "bullet") return measureLinkedHeight(bk.text, W - T.indent, { plainFont: FONT_REG, plainSize: T.body, lineGap: T.lead }, bk.links) + T.bulletGap;
      if (bk.type === "gap") return T.entryGap * 0.5;
      return measureLinkedHeight(bk.text, W, { plainFont: FONT_REG, plainSize: T.body, lineGap: T.lead }, bk.links) + T.bulletGap;
    };

    let afterEntry = false;
    let hasPrintedHeading = false;

    blocks.forEach((b, idx) => {
      switch (b.type) {
        case "name": {
          font(FONT_BOLD, T.name, INK);
          const h = textH(b.text, W, { lineGap: 0 });
          const startY = doc.y;
          doc.text(safe(b.text), M.left, startY, { width: W, align: "center", lineGap: 0 });
          track(startY + h);
          doc.y = startY + h + 2.0;
          break;
        }
        case "subtitle": {
          font(FONT_BOLD, T.subtitle, SUBTLE);
          const h = textH(b.text, W, { lineGap: 0.5 });
          const startY = doc.y;
          doc.text(safe(b.text), M.left, startY, { width: W, align: "center", lineGap: 0.5 });
          track(startY + h);
          doc.y = startY + h + 2.0;
          break;
        }
        case "contact": {
          const size = T.contact;
          const iconSize = size * 0.86;
          const iconGap = 3;
          const SEP = "  |  ";
          const items = (b.items || String(b.text).split(" | ").map((text) => ({ text, type: "text" })))
            .map((item) => {
              const linkInfo = resolveContactLinks(item, { phoneEnabled });
              return { item, linkInfo, icon: iconTypeFor(item, linkInfo) };
            });
          font(FONT_REG, size, MUTED);
          const sepW = doc.widthOfString(SEP);
          const widthOf = (e) => (e.icon ? iconSize + iconGap : 0) + doc.widthOfString(safe(e.item.text));
          const lines = [];
          let current = [];
          let currentW = 0;
          for (const e of items) {
            const w = widthOf(e);
            if (current.length && currentW + sepW + w > W) { lines.push({ entries: current, w: currentW }); current = []; currentW = 0; }
            currentW += (current.length ? sepW : 0) + w;
            current.push(e);
          }
          if (current.length) lines.push({ entries: current, w: currentW });
          const lineH = doc.currentLineHeight(false);
          const ascent = (doc._font.ascender / 1000) * size;
          for (const line of lines) {
            const startY = doc.y;
            let x = M.left + Math.max(0, (W - line.w) / 2);
            line.entries.forEach((e, i) => {
              if (i) { font(FONT_REG, size, MUTED); doc.text(SEP, x, startY, { lineBreak: false }); x += sepW; }
              const x0 = x;
              const info = e.linkInfo;
              const hasLink = info.mode === "whole" || (info.mode === "spans" && info.spans?.length > 0);
              const iconColor = hasLink ? LINK_COLOR : MUTED;
              if (e.icon) {
                drawContactIcon(doc, e.icon, x, startY + ascent - iconSize + 0.2, iconSize, iconColor);
                x += iconSize + iconGap;
              }
              if (info.mode === "whole") {
                font(FONT_REG, size, LINK_COLOR);
                const tw = doc.widthOfString(safe(e.item.text));
                doc.text(safe(e.item.text), x, startY, { lineBreak: false });
                x += tw;
                doc.link(x0, startY, x - x0, lineH, info.href);
              } else if (info.mode === "spans") {
                const str = String(e.item.text);
                let pos = 0;
                for (const sp of info.spans) {
                  if (sp.start > pos) {
                    const pre = str.slice(pos, sp.start);
                    font(FONT_REG, size, MUTED);
                    doc.text(safe(pre), x, startY, { lineBreak: false });
                    x += doc.widthOfString(safe(pre));
                  }
                  const lx0 = x;
                  font(FONT_REG, size, LINK_COLOR);
                  doc.text(safe(sp.displayText), x, startY, { lineBreak: false });
                  const lw = doc.widthOfString(safe(sp.displayText));
                  x += lw;
                  doc.link(lx0, startY, lw, lineH, sp.href);
                  pos = sp.end;
                }
                if (pos < str.length) {
                  const post = str.slice(pos);
                  font(FONT_REG, size, MUTED);
                  doc.text(safe(post), x, startY, { lineBreak: false });
                  x += doc.widthOfString(safe(post));
                }
              } else {
                font(FONT_REG, size, MUTED);
                const tw = doc.widthOfString(safe(e.item.text));
                doc.text(safe(e.item.text), x, startY, { lineBreak: false });
                x += tw;
              }
            });
            track(startY + lineH);
            doc.y = startY + lineH + 1.8;
          }
          break;
        }
        case "heading": {
          afterEntry = false;
          const preGap = hasPrintedHeading ? T.secGap : Math.max(4, T.secGap * 0.7);
          let minBodyNeeded = estimateBlockH(idx) + estimateBlockH(idx + 1);
          if (blocks[idx + 1]?.type === "entryHeader") {
            minBodyNeeded += estimateBlockH(idx + 2);
            if (blocks[idx + 2]?.type === "tech") minBodyNeeded += estimateBlockH(idx + 3);
          }
          const broke = ensureSpace(preGap + minBodyNeeded);
          if (!broke) gap(preGap);
          hasPrintedHeading = true;
          font(FONT_BOLD, T.heading, ACCENT);
          const lineH = doc.currentLineHeight(false);
          const startY = doc.y;
          doc.text(safe(b.text.toUpperCase()), M.left, startY, { width: W, characterSpacing: 0.3, lineGap: 0 });
          const ruleY = startY + lineH + 1.8;
          doc.moveTo(M.left, ruleY).lineTo(M.left + W, ruleY).lineWidth(0.75).strokeColor(ACCENT).stroke();
          track(ruleY + 0.5);
          doc.y = ruleY + T.ruleGap;
          break;
        }
        case "entryHeader": {
          const preGap = afterEntry ? T.entryGap : Math.max(0.5, T.entryGap * 0.25);
          let entryFollowH = estimateBlockH(idx) + estimateBlockH(idx + 1);
          if (blocks[idx + 1]?.type === "tech") entryFollowH += estimateBlockH(idx + 2);
          const broke = ensureSpace(preGap + entryFollowH);
          if (!broke) gap(preGap);
          afterEntry = true;
          const { left, date } = splitTrailingDate(b.text);
          if (date) {
            font(FONT_REG, T.date, MUTED);
            const dateW = doc.widthOfString(safe(date)) + 1;
            const dateLineH = doc.currentLineHeight(false);
            if (dateW < W * 0.45) {
              const leftW = W - dateW - 6;
              const measureLeftW = (sz) => inlineWidth(left, b.links, FONT_BOLD, sz);
              const minReadable = 9.0;
              const entrySize = measureLeftW(T.entry) <= leftW ? T.entry : measureLeftW(minReadable) <= leftW ? minReadable : T.entry;
              const y = doc.y;
              font(FONT_BOLD, entrySize, INK);
              const entryLineH = doc.currentLineHeight(false);
              writeLinkedText(left, M.left, y, leftW, { plainFont: FONT_BOLD, plainSize: entrySize, plainColor: INK, lineGap: 0.4 }, b.links);
              const leftEndY = Math.max(doc.y, y + entryLineH);
              const dateY = y + Math.max(0, (entrySize - T.date) * 0.75);
              font(FONT_REG, T.date, MUTED);
              doc.text(safe(date), M.left + W - dateW, dateY, { lineBreak: false });
              const endY = Math.max(leftEndY, dateY + dateLineH);
              track(endY);
              doc.y = endY;
            } else {
              font(FONT_BOLD, T.entry, INK);
              const y = doc.y;
              writeLinkedText(b.text, M.left, y, W, { plainFont: FONT_BOLD, plainSize: T.entry, plainColor: INK, lineGap: 0.4 }, b.links);
              track(doc.y);
            }
          } else {
            const y = doc.y;
            font(FONT_BOLD, T.entry, INK);
            writeLinkedText(b.text, M.left, y, W, { plainFont: FONT_BOLD, plainSize: T.entry, plainColor: INK, lineGap: 0.4 }, b.links);
            const usedH = Math.max(doc.y - y, doc.currentLineHeight(false));
            track(y + usedH);
            doc.y = y + usedH;
          }
          gap(0.8);
          break;
        }
        case "bullet": {
          const indent = T.indent;
          font(FONT_REG, T.body, INK);
          const h = measureLinkedHeight(b.text, W - indent, { plainFont: FONT_REG, plainSize: T.body, lineGap: T.lead }, b.links);
          // Orphan protection: if this is the second-to-last bullet of an entry/section and only
          // the final bullet would spill onto the next page, move the last two bullets together.
          const isSecondToLastBullet = blocks[idx + 1]?.type === "bullet" && blocks[idx + 2]?.type !== "bullet";
          const prevWasBullet = blocks[idx - 1]?.type === "bullet";
          const nextBulletH = isSecondToLastBullet ? estimateBlockH(idx + 1) : 0;
          if (allowMultiPage && isSecondToLastBullet && prevWasBullet && doc.y > M.top + 8 && doc.y + h + T.bulletGap + nextBulletH > bottomLimit) {
            nextPage();
          } else {
            ensureSpace(h);
          }
          const y = doc.y;
          font(FONT_REG, T.body, INK);
          doc.text("•", M.left + 2, y, { lineBreak: false });
          const usedH = writeLinkedText(b.text, M.left + indent, y, W - indent, { plainFont: FONT_REG, plainSize: T.body, plainColor: INK, lineGap: T.lead, align: "justify" }, b.links);
          const finalH = Math.max(h, usedH);
          track(y + finalH);
          doc.y = y + finalH + T.bulletGap;
          break;
        }
        case "gap":
          if (!allowMultiPage || doc.y > M.top + 8) gap(T.entryGap * 0.5);
          break;
        case "tech": {
          font(FONT_ITAL, T.sub, MUTED);
          const h = measureLinkedHeight(b.text, W, { plainFont: FONT_ITAL, plainSize: T.sub, lineGap: T.lead }, b.links);
          ensureSpace(h + estimateBlockH(idx + 1));
          const y = doc.y;
          const usedH = writeLinkedText(b.text, M.left, y, W, { plainFont: FONT_ITAL, plainSize: T.sub, plainColor: MUTED, lineGap: T.lead, align: "left" }, b.links);
          const finalH = Math.max(h, usedH);
          track(y + finalH);
          doc.y = y + finalH + T.bulletGap;
          break;
        }
        default: {
          const m = !afterEntry && b.text.match(/^([^:]{2,35}):\s+(.+)$/);
          if (m) {
            font(FONT_REG, T.body, INK);
            const estH = textH(b.text, W, { lineGap: T.lead });
            ensureSpace(estH);
            const y = doc.y;
            font(FONT_BOLD, T.body, INK);
            doc.text(safe(`${m[1]}: `), M.left, y, { width: W, continued: true, lineGap: T.lead });
            font(FONT_REG, T.body, INK);
            doc.text(safe(m[2]), { lineGap: T.lead });
            const usedH = Math.max(doc.y - y, doc.currentLineHeight(false));
            track(y + usedH);
            doc.y = y + usedH + T.bulletGap;
          } else {
            const plainFont = afterEntry ? FONT_ITAL : FONT_REG;
            const plainSize = afterEntry ? T.sub : T.body;
            const plainColor = afterEntry ? MUTED : INK;
            const h = measureLinkedHeight(b.text, W, { plainFont, plainSize, lineGap: T.lead }, b.links);
            ensureSpace(h);
            const y = doc.y;
            const align = afterEntry ? "left" : "justify";
            const usedH = writeLinkedText(b.text, M.left, y, W, { plainFont, plainSize, plainColor, lineGap: T.lead, align }, b.links);
            const finalH = Math.max(h, usedH);
            track(y + finalH);
            doc.y = y + finalH + T.bulletGap;
          }
        }
      }
    });
    doc.end();
  });
}

async function selectLayoutPreset(p, { maxPages = 2, phoneEnabled = true, conservativeDocx = false } = {}) {
  let firstPass = null;
  for (let i = 0; i < LAYOUT_PRESETS.length; i += 1) {
    const preset = LAYOUT_PRESETS[i];
    const r = await renderPdf(p, preset, { allowMultiPage: false, phoneEnabled });
    if (i === 0) firstPass = r;
    if (r.pages === 1 && !r.overflowed) {
      // For DOCX, Word/LibreOffice line metrics can be ~2% taller than PDFKit on dense pages.
      // If the page bottom sits within 8pt of the bottom margin and a slightly tighter 1-page
      // preset exists, step down one preset so Word does not spill an extra line onto page 2.
      const limit = 841.89 - preset.my;
      if (conservativeDocx && r.maxBottomY > limit - 8 && i + 1 < LAYOUT_PRESETS.length) {
        const nextR = await renderPdf(p, LAYOUT_PRESETS[i + 1], { allowMultiPage: false, phoneEnabled });
        if (nextR.pages === 1 && !nextR.overflowed) return { preset: LAYOUT_PRESETS[i + 1], pdfResult: nextR, pageTarget: 1 };
      }
      return { preset, pdfResult: r, pageTarget: 1 };
    }
  }
  if (maxPages <= 1) throw new ResumeLayoutError();

  // Multi-page fallback: start from the comfortable 2-page preset and tighten progressively
  // until the document fits cleanly within `maxPages` (2 pages by default) at readable sizes.
  const multiCandidates = [TWO_PAGE_PRESET, ...LAYOUT_PRESETS.slice(2)];
  let bestMulti = null;
  for (let i = 0; i < multiCandidates.length; i += 1) {
    const preset = multiCandidates[i];
    const r = await renderPdf(p, preset, { allowMultiPage: true, phoneEnabled });
    bestMulti = { preset, pdfResult: r, pageTarget: r.pages, firstPass };
    if (r.pages <= maxPages) {
      if (conservativeDocx && r.maxBottomY > (841.89 - preset.my) - 8 && i + 1 < multiCandidates.length) {
        const nextR = await renderPdf(p, multiCandidates[i + 1], { allowMultiPage: true, phoneEnabled });
        if (nextR.pages <= r.pages) return { preset: multiCandidates[i + 1], pdfResult: nextR, pageTarget: nextR.pages, firstPass };
      }
      return bestMulti;
    }
  }
  return bestMulti;
}

async function toPdf(profile, opts = {}) {
  const p = ensureLinksBound(profile);
  const phoneEnabled = isPhoneLinksEnabled("pdf", opts);
  const { pdfResult } = await selectLayoutPreset(p, { maxPages: opts.maxPages ?? 2, phoneEnabled });
  return pdfResult.buffer;
}

// ---- DOCX Renderer ---------------------------------------------------------
const ptToTwip = (pt) => Math.round(pt * 20);
const halfPt = (pt) => Math.round(pt * 2);
// Strip XML 1.0 illegal control characters so direct callers never produce corrupt OOXML.
const xmlSafe = (s) => String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

function createWidthEstimator() {
  const PDFDocument = require("pdfkit");
  const probe = new PDFDocument({ size: "A4", autoFirstPage: false });
  return (str, sizePt, bold = false) => {
    probe.font(bold ? RESUME_FORMAT_CONFIG.fonts.pdfBold : RESUME_FORMAT_CONFIG.fonts.pdf).fontSize(sizePt);
    return probe.widthOfString(xmlSafe(str));
  };
}

async function toDocx(profile, opts = {}) {
  const docx = require("docx");
  const {
    Document,
    Packer,
    Paragraph,
    TextRun,
    ExternalHyperlink,
    AlignmentType,
    BorderStyle,
    TabStopType,
    UnderlineType,
    LevelFormat,
    LineRuleType,
    PageOrientation,
  } = docx;

  const p = ensureLinksBound(profile);
  const phoneEnabled = isPhoneLinksEnabled("docx", opts);
  const { preset: T, pageTarget } = await selectLayoutPreset(p, {
    maxPages: opts.maxPages ?? 2,
    phoneEnabled,
    conservativeDocx: true,
  });

  const DOC_FONT = RESUME_FORMAT_CONFIG.fonts.docx;
  const A4_WIDTH_TWIP = 11906;
  const A4_HEIGHT_TWIP = 16838;
  const marginX = ptToTwip(T.mx);
  const marginY = ptToTwip(T.my);
  const contentTwip = A4_WIDTH_TWIP - marginX * 2;
  const contentPt = 595.28 - T.mx * 2;
  const allowMultiPage = pageTarget > 1;
  const measurePt = createWidthEstimator();

  const makeLinkRun = (text, href, sizePt) => new ExternalHyperlink({
    link: xmlSafe(href),
    children: [
      new TextRun({
        text: xmlSafe(text),
        font: DOC_FONT,
        size: halfPt(sizePt),
        color: LINK_COLOR_HEX,
        bold: RESUME_FORMAT_CONFIG.linkBold,
        underline: { type: UnderlineType.NONE },
      }),
    ],
  });

  const makeTextWithLinks = (text, links, { sizePt, bold = false, italics = false, color = INK.replace("#", "") }) => {
    const str = xmlSafe(text);
    const spans = resolveTextLinkSpans(str, links);
    if (!spans.length) {
      return [new TextRun({ text: str, font: DOC_FONT, size: halfPt(sizePt), bold, italics, color })];
    }
    const runs = [];
    let pos = 0;
    for (const sp of spans) {
      if (sp.start > pos) {
        runs.push(new TextRun({ text: str.slice(pos, sp.start), font: DOC_FONT, size: halfPt(sizePt), bold, italics, color }));
      }
      runs.push(makeLinkRun(sp.displayText, sp.href, sizePt));
      pos = sp.end;
    }
    if (pos < str.length) {
      runs.push(new TextRun({ text: str.slice(pos), font: DOC_FONT, size: halfPt(sizePt), bold, italics, color }));
    }
    return runs;
  };

  const makeContactParagraphs = (b) => {
    const items = b.items || String(b.text).split(" | ").map((text) => ({ text, type: "text" }));
    const sep = "  |  ";
    const sepW = measurePt(sep, T.contact, false);
    const lines = [];
    let cur = [];
    let curW = 0;
    for (const item of items) {
      const w = measurePt(item.text, T.contact, false);
      if (cur.length && curW + sepW + w > contentPt * 0.96) {
        lines.push(cur);
        cur = [];
        curW = 0;
      }
      curW += (cur.length ? sepW : 0) + w;
      cur.push(item);
    }
    if (cur.length) lines.push(cur);

    const mutedHex = MUTED.replace("#", "");
    return lines.map((lineItems, li) => {
      const children = [];
      lineItems.forEach((item, idx) => {
        if (idx > 0) children.push(new TextRun({ text: sep, font: DOC_FONT, size: halfPt(T.contact), color: mutedHex }));
        const info = resolveContactLinks(item, { phoneEnabled });
        if (info.mode === "whole") {
          children.push(makeLinkRun(item.text, info.href, T.contact));
        } else if (info.mode === "spans") {
          const str = xmlSafe(item.text);
          let pos = 0;
          for (const sp of info.spans) {
            if (sp.start > pos) {
              children.push(new TextRun({ text: str.slice(pos, sp.start), font: DOC_FONT, size: halfPt(T.contact), color: mutedHex }));
            }
            children.push(makeLinkRun(sp.displayText, sp.href, T.contact));
            pos = sp.end;
          }
          if (pos < str.length) {
            children.push(new TextRun({ text: str.slice(pos), font: DOC_FONT, size: halfPt(T.contact), color: mutedHex }));
          }
        } else {
          children.push(new TextRun({ text: xmlSafe(item.text), font: DOC_FONT, size: halfPt(T.contact), color: mutedHex }));
        }
      });
      return new Paragraph({
        alignment: AlignmentType.CENTER,
        keepLines: true,
        spacing: { before: 0, after: ptToTwip(li === lines.length - 1 ? 3 : 1.5), line: Math.round(((T.contact + 1.5) / T.contact) * 240), lineRule: LineRuleType.AUTO },
        children,
      });
    });
  };

  const bodyLineRule = Math.round(((T.body + T.lead) / T.body) * 240);
  const blocks = toBlocks(p);
  const kids = [];
  let afterEntry = false;
  let hasPrintedHeading = false;

  blocks.forEach((b, idx) => {
    switch (b.type) {
      case "name":
        kids.push(new Paragraph({
          alignment: AlignmentType.CENTER,
          keepNext: true,
          keepLines: true,
          spacing: { before: 0, after: ptToTwip(2) },
          children: [new TextRun({ text: xmlSafe(b.text), font: DOC_FONT, bold: true, size: halfPt(T.name), color: INK.replace("#", "") })],
        }));
        break;
      case "subtitle":
        kids.push(new Paragraph({
          alignment: AlignmentType.CENTER,
          keepNext: true,
          keepLines: true,
          spacing: { before: 0, after: ptToTwip(2) },
          children: [new TextRun({ text: xmlSafe(b.text), font: DOC_FONT, bold: true, size: halfPt(T.subtitle), color: SUBTLE.replace("#", "") })],
        }));
        break;
      case "contact":
        kids.push(...makeContactParagraphs(b));
        break;
      case "heading": {
        afterEntry = false;
        const preGap = hasPrintedHeading ? T.secGap : Math.max(4, T.secGap * 0.7);
        hasPrintedHeading = true;
        kids.push(new Paragraph({
          alignment: AlignmentType.LEFT,
          keepNext: true,
          keepLines: true,
          spacing: { before: ptToTwip(preGap), after: ptToTwip(T.ruleGap) },
          border: {
            bottom: { color: ACCENT.replace("#", ""), space: 2, style: BorderStyle.SINGLE, size: 6 },
          },
          children: [new TextRun({ text: xmlSafe(b.text).toUpperCase(), font: DOC_FONT, bold: true, size: halfPt(T.heading), color: ACCENT.replace("#", "") })],
        }));
        break;
      }
      case "entryHeader": {
        const preGap = afterEntry ? T.entryGap : Math.max(0.5, T.entryGap * 0.25);
        afterEntry = true;
        const { left, date } = splitTrailingDate(b.text);
        const ARIAL_WIDTH_MARGIN = 1.04;
        const dateW = date ? measurePt(date, T.date, false) * ARIAL_WIDTH_MARGIN : 0;
        if (date && dateW < contentPt * 0.45) {
          const leftW = contentPt - dateW - 10;
          const fitCandidate = [T.entry, Math.min(T.entry, 9.0), Math.min(T.entry, 8.5)]
            .find((sz) => measurePt(left, sz, true) * ARIAL_WIDTH_MARGIN <= leftW);
          if (fitCandidate) {
            const children = [
              ...makeTextWithLinks(left, b.links, { sizePt: fitCandidate, bold: true, color: INK.replace("#", "") }),
              new TextRun({ text: "\t", font: DOC_FONT, size: halfPt(fitCandidate) }),
              new TextRun({ text: xmlSafe(date), font: DOC_FONT, size: halfPt(T.date), color: MUTED.replace("#", ""), bold: false }),
            ];
            kids.push(new Paragraph({
              alignment: AlignmentType.LEFT,
              keepNext: true,
              keepLines: true,
              tabStops: [{ type: TabStopType.RIGHT, position: contentTwip }],
              spacing: { before: ptToTwip(preGap), after: ptToTwip(1) },
              children,
            }));
          } else {
            const entrySize = Math.min(T.entry, 9.0);
            kids.push(new Paragraph({
              alignment: AlignmentType.LEFT,
              keepNext: true,
              keepLines: true,
              spacing: { before: ptToTwip(preGap), after: ptToTwip(1) },
              children: [
                ...makeTextWithLinks(left, b.links, { sizePt: entrySize, bold: true, color: INK.replace("#", "") }),
                new TextRun({ text: "  |  ", font: DOC_FONT, size: halfPt(T.date), color: MUTED.replace("#", ""), bold: false }),
                new TextRun({ text: xmlSafe(date), font: DOC_FONT, size: halfPt(T.date), color: MUTED.replace("#", ""), bold: false }),
              ],
            }));
          }
        } else {
          kids.push(new Paragraph({
            alignment: AlignmentType.LEFT,
            keepNext: true,
            keepLines: true,
            spacing: { before: ptToTwip(preGap), after: ptToTwip(1) },
            children: makeTextWithLinks(b.text, b.links, { sizePt: T.entry, bold: true, color: INK.replace("#", "") }),
          }));
        }
        break;
      }
      case "tech":
        kids.push(new Paragraph({
          alignment: AlignmentType.LEFT,
          keepNext: true,
          keepLines: true,
          spacing: { before: 0, after: ptToTwip(1.5), line: Math.round(((T.sub + T.lead) / T.sub) * 240), lineRule: LineRuleType.AUTO },
          children: makeTextWithLinks(b.text, b.links, { sizePt: T.sub, italics: true, color: MUTED.replace("#", "") }),
        }));
        break;
      case "skillLine": {
        const m = b.text.match(/^([^:]{2,35}):\s+(.+)$/);
        const children = m
          ? [
              new TextRun({ text: `${xmlSafe(m[1])}: `, font: DOC_FONT, bold: true, size: halfPt(T.body), color: INK.replace("#", "") }),
              new TextRun({ text: xmlSafe(m[2]), font: DOC_FONT, size: halfPt(T.body), color: INK.replace("#", "") }),
            ]
          : makeTextWithLinks(b.text, b.links, { sizePt: T.body, color: INK.replace("#", "") });
        kids.push(new Paragraph({
          alignment: AlignmentType.LEFT,
          keepLines: true,
          spacing: { before: 0, after: ptToTwip(T.bulletGap), line: bodyLineRule, lineRule: LineRuleType.AUTO },
          children,
        }));
        break;
      }
      case "bullet": {
        const isSecondToLastBullet = blocks[idx + 1]?.type === "bullet" && blocks[idx + 2]?.type !== "bullet";
        const prevWasBullet = blocks[idx - 1]?.type === "bullet";
        const isLongWrapped = b.text.length > 75;
        kids.push(new Paragraph({
          alignment: isLongWrapped ? AlignmentType.JUSTIFIED : AlignmentType.LEFT,
          numbering: { reference: "resume-bullets", level: 0 },
          keepLines: true,
          keepNext: allowMultiPage && isSecondToLastBullet && prevWasBullet,
          spacing: { before: 0, after: ptToTwip(T.bulletGap), line: bodyLineRule, lineRule: LineRuleType.AUTO },
          children: makeTextWithLinks(b.text, b.links, { sizePt: T.body, color: INK.replace("#", "") }),
        }));
        break;
      }
      case "gap":
        kids.push(new Paragraph({
          spacing: { before: 0, after: ptToTwip(T.entryGap * 0.4), line: 240, lineRule: LineRuleType.AUTO },
          children: [],
        }));
        break;
      default: {
        const isNarrative = !afterEntry && b.text.length > 85;
        kids.push(new Paragraph({
          alignment: isNarrative ? AlignmentType.JUSTIFIED : AlignmentType.LEFT,
          keepLines: true,
          spacing: {
            before: 0,
            after: ptToTwip(T.bulletGap),
            line: afterEntry ? Math.round(((T.sub + T.lead) / T.sub) * 240) : bodyLineRule,
            lineRule: LineRuleType.AUTO,
          },
          children: makeTextWithLinks(b.text, b.links, {
            sizePt: afterEntry ? T.sub : T.body,
            italics: afterEntry,
            color: (afterEntry ? MUTED : INK).replace("#", ""),
          }),
        }));
      }
    }
  });

  const doc = new Document({
    title: p.personalInfo?.name ? `${xmlSafe(p.personalInfo.name)} - Resume` : "Resume",
    creator: xmlSafe(p.personalInfo?.name || "TrackTrail"),
    styles: {
      default: {
        document: {
          run: { font: DOC_FONT, size: halfPt(T.body), color: INK.replace("#", "") },
          paragraph: { spacing: { before: 0, after: 0 } },
        },
        hyperlink: {
          run: {
            font: DOC_FONT,
            color: LINK_COLOR_HEX,
            bold: RESUME_FORMAT_CONFIG.linkBold,
            underline: { type: UnderlineType.NONE },
          },
        },
      },
    },
    numbering: {
      config: [
        {
          reference: "resume-bullets",
          levels: [
            {
              level: 0,
              format: LevelFormat.BULLET,
              text: "\u2022",
              alignment: AlignmentType.LEFT,
              style: {
                paragraph: {
                  indent: { left: ptToTwip(T.indent + 3), hanging: ptToTwip(T.indent - 2) },
                },
                run: { font: DOC_FONT, size: halfPt(T.body), color: INK.replace("#", "") },
              },
            },
          ],
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: A4_WIDTH_TWIP, height: A4_HEIGHT_TWIP, orientation: PageOrientation.PORTRAIT },
            margin: { top: marginY, bottom: marginY, left: marginX, right: marginX },
          },
        },
        children: kids,
      },
    ],
  });

  return Packer.toBuffer(doc);
}

async function exportProfile(profile, format, opts = {}) {
  const f = EXPORT_FORMATS[format];
  if (!f) throw Object.assign(new Error(`Unsupported export format: ${format}`), { status: 400 });
  let body;
  if (format === "txt") body = Buffer.from(toText(profile), "utf8");
  else if (format === "md") body = Buffer.from(toMarkdown(profile), "utf8");
  else if (format === "html") body = Buffer.from(toHtml(profile, opts), "utf8");
  else if (format === "docx") body = await toDocx(profile, opts);
  else body = await toPdf(profile, opts);
  return { buffer: body, mime: f.mime, ext: f.ext };
}

module.exports = {
  ResumeLayoutError,
  LAYOUT_PRESETS,
  TWO_PAGE_PRESET,
  splitTrailingDate,
  selectLayoutPreset,
  toBlocks,
  toText,
  toMarkdown,
  toHtml,
  exportProfile,
  EXPORT_FORMATS,
};
