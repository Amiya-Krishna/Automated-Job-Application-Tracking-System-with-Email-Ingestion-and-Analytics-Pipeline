// Renders a ResumeProfile to plain text / Markdown / HTML / DOCX / PDF.
// Layout is deliberately a simple single column with standard headings and
// real bullets: that is what ATS parsers read best. Rendering only ever
// prints what is in the profile; it has no way to add content.

const EXPORT_FORMATS = {
  txt: { mime: "text/plain; charset=utf-8", ext: "txt" },
  md: { mime: "text/markdown; charset=utf-8", ext: "md" },
  html: { mime: "text/html; charset=utf-8", ext: "html" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx" },
  pdf: { mime: "application/pdf", ext: "pdf" },
};

const { locateLabel, ensureLinksBound } = require("./linkBinding");
const { iconTypeFor, drawContactIcon } = require("./contactIcons");

const BULLET_PREFIX = /^\s*(?:[•●▪◦‣∙·▸►➢➤✓✔■□○*]|[-–—](?=\s)|\d{1,2}[.)](?=\s))\s*/;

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

  for (const key of p.sectionOrder || []) {
    if (key === "summary" && p.summary?.text) { push("heading", p.sectionTitles.summary); push("text", p.summary.text, p.summary.links); }
    else if (key === "education" && p.education?.length) {
      push("heading", p.sectionTitles.education);
      p.education.forEach((e, i) => {
        e.lines.forEach((l, li) => push(li === 0 ? "entryHeader" : "line", l.text, l.links));
        if (i < p.education.length - 1) B.push({ type: "gap", text: "" });
      });
    } else if ((key === "experience" || key === "projects") && p[key]?.length) {
      push("heading", p.sectionTitles[key]);
      for (const e of p[key]) {
        e.headerLines.forEach((h, i) => push(i === 0 ? "entryHeader" : "line", h.text, h.links));
        if (e.tech) push("line", e.tech.text, e.tech.links);
        e.bullets.forEach((b) => push("bullet", b.text, b.links));
      }
    } else if (key === "skills" && p.skills?.length) {
      push("heading", p.sectionTitles.skills);
      for (const g of p.skills) push("line", `${g.category ? `${g.category}: ` : ""}${g.items.map((i) => i.text).join(", ")}`);
    } else if ((key === "certifications" || key === "achievements") && p[key]?.length) {
      push("heading", p.sectionTitles[key]);
      for (const c of p[key]) push("bullet", c.text, c.links);
    } else {
      const ex = (p.extraSections || []).find((s) => s.id === key);
      if (ex && ex.lines?.length) {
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

function toHtml(p, { title } = {}) {
  const blocks = toBlocks(p);
  let html = "";
  let inList = false;
  const closeList = () => { if (inList) { html += "</ul>\n"; inList = false; } };
  for (const b of blocks) {
    if (b.type !== "bullet") closeList();
    if (b.type === "name") html += `<h1>${esc(b.text)}</h1>\n`;
    else if (b.type === "subtitle") html += `<p class="subtitle"><strong>${esc(b.text)}</strong></p>\n`;
    else if (b.type === "contact") html += `<p class="contact">${esc(b.text)}</p>\n`;
    else if (b.type === "heading") html += `<h2>${esc(b.text)}</h2>\n`;
    else if (b.type === "entryHeader") html += `<p class="entry"><strong>${esc(b.text)}</strong></p>\n`;
    else if (b.type === "bullet") { if (!inList) { html += "<ul>\n"; inList = true; } html += `<li>${esc(b.text)}</li>\n`; }
    else if (b.type === "gap") html += "";
    else html += `<p>${esc(b.text)}</p>\n`;
  }
  closeList();
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title || p.personalInfo?.name || "Resume")}</title>
<style>
body{font-family:Arial,Helvetica,sans-serif;font-size:11pt;line-height:1.35;color:#111;max-width:780px;margin:24px auto;padding:0 16px}
h1{font-size:20pt;margin:0 0 4px}h2{font-size:12pt;border-bottom:1px solid #999;margin:16px 0 6px;padding-bottom:2px;text-transform:uppercase}
p{margin:2px 0}.subtitle{color:#1f2937}.contact{color:#333}.entry{margin-top:8px}ul{margin:2px 0 6px 20px;padding:0}li{margin:1px 0}
@media print{body{margin:0;max-width:none}}
</style></head><body>
${html}</body></html>
`;
}

async function toDocx(p) {
  const docx = require("docx");
  const { Document, Packer, Paragraph, TextRun } = docx;
  const kids = toBlocks(p).map((b) => {
    switch (b.type) {
      case "name": return new Paragraph({ children: [new TextRun({ text: b.text, bold: true, size: 36 })] });
      case "subtitle": return new Paragraph({ children: [new TextRun({ text: b.text, bold: true })] });
      case "heading": return new Paragraph({ spacing: { before: 240, after: 60 }, children: [new TextRun({ text: b.text.toUpperCase(), bold: true, size: 24 })] });
      case "entryHeader": return new Paragraph({ spacing: { before: 100 }, children: [new TextRun({ text: b.text, bold: true })] });
      case "bullet": return new Paragraph({ text: b.text, bullet: { level: 0 } });
      case "gap": return new Paragraph({ text: "" });
      default: return new Paragraph({ children: [new TextRun(b.text)] });
    }
  });
  const doc = new Document({ sections: [{ properties: {}, children: kids }] });
  return Packer.toBuffer(doc);
}

// ---- PDF -------------------------------------------------------------------
// Single-column, ATS-friendly A4 layout using the built-in Helvetica family (real,
// selectable text; no images, tables or text boxes). Fits strictly on 1 A4 page
// with 10-14 mm margins and readable typography (>= 9 pt body).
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

// Progressive single-page layout presets (margins 10.0-12.7 mm, body >= 9.0 pt, headings 10-11 pt, name 16-17.5 pt).
const PDF_PRESETS = [
  { mx: 36, my: 34, name: 17.5, subtitle: 10.2, contact: 9.4, heading: 10.8, entry: 10.0, date: 9.4, body: 9.8, sub: 9.3, lead: 1.5, secGap: 9.0, ruleGap: 4.0, entryGap: 5.0, bulletGap: 1.5, indent: 12.0 },
  { mx: 33, my: 31, name: 17.0, subtitle: 10.0, contact: 9.2, heading: 10.5, entry: 9.7, date: 9.2, body: 9.5, sub: 9.1, lead: 1.1, secGap: 7.5, ruleGap: 3.5, entryGap: 4.0, bulletGap: 1.1, indent: 11.5 },
  { mx: 31, my: 29.8, name: 16.5, subtitle: 9.8, contact: 9.0, heading: 10.2, entry: 9.5, date: 9.0, body: 9.2, sub: 9.0, lead: 0.8, secGap: 6.0, ruleGap: 3.0, entryGap: 3.0, bulletGap: 0.7, indent: 11.0 },
  { mx: 29.5, my: 29.0, name: 16.2, subtitle: 9.6, contact: 9.0, heading: 10.1, entry: 9.4, date: 9.0, body: 9.1, sub: 9.0, lead: 0.65, secGap: 5.5, ruleGap: 2.8, entryGap: 2.8, bulletGap: 0.55, indent: 10.5 },
  { mx: 28.35, my: 28.35, name: 16.0, subtitle: 9.5, contact: 9.0, heading: 10.0, entry: 9.3, date: 9.0, body: 9.0, sub: 9.0, lead: 0.45, secGap: 4.8, ruleGap: 2.4, entryGap: 2.2, bulletGap: 0.4, indent: 10.5 },
  { mx: 28.35, my: 28.35, name: 16.0, subtitle: 9.2, contact: 9.0, heading: 10.0, entry: 9.1, date: 9.0, body: 9.0, sub: 9.0, lead: 0.15, secGap: 3.6, ruleGap: 2.0, entryGap: 1.6, bulletGap: 0.15, indent: 10.0 },
];

const FIXED_PDF_DATE = new Date(0);

class ResumeLayoutError extends Error {
  constructor() {
    super("This tailored resume cannot fit on one A4 page without removing content or making it unreadable. Shorten the source content, then export again.");
    this.name = "ResumeLayoutError";
    this.status = 422;
    this.code = "resume_does_not_fit_one_page";
  }
}

const toUri = (item) => {
  if (isHref(item?.href)) return item.href; // destination observed in the uploaded file wins
  const raw = String(item?.href || item?.text || "").trim();
  if (item?.type === "email" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return `mailto:${raw.replace(/^mailto:/i, "")}`;
  if (item?.type === "phone" || /^\+?[\d()\s.-]{7,}$/.test(raw)) return `tel:${raw.replace(/^tel:/i, "").replace(/\s/g, "")}`;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^(?:www\.)?(?:linkedin\.com|github\.com|gitlab\.com)\//i.test(raw)) return `https://${raw}`;
  return null;
};

const LINK_BLUE = "#0B5CAD";
const isHref = (v) => /^(?:https?:\/\/|mailto:|tel:)/i.test(v || "");

function renderPdf(p, T) {
  const PDFDocument = require("pdfkit");
  return new Promise((resolve, reject) => {
    const M = { top: T.my, bottom: T.my, left: T.mx, right: T.mx };
    // bottom: 0 inside PDFKit prevents phantom empty overflow pages caused by trailing lineGap;
    // actual vertical overflow against `page.height - T.my` is tracked explicitly via `maxBottomY`.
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
    const WINANSI = /[\u0009 -~ -ÿ–—‘’‚“”„†‡•…‰‹›€™]/;
    const MAP = { "₹": "Rs. ", "→": "->", "←": "<-", "↔": "<->", "−": "-", "‐": "-", "‑": "-", "‒": "-", "≥": ">=", "≤": "<=", "≈": "~", "●": "•", "▪": "•", "◦": "•", "■": "•", "▶": ">", "★": "*", "✓": "v", "✔": "v", "​": "", "‌": "", "‍": "", "﻿": "", " ": " ", " ": " ", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ı": "i" };
    const safe = (s) => Array.from(String(s)).map((ch) => {
      if (WINANSI.test(ch)) return ch;
      if (MAP[ch] !== undefined) return MAP[ch];
      const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
      return base && WINANSI.test(base) ? base : "?";
    }).join("");

    const W = doc.page.width - M.left - M.right;
    const bottomLimit = doc.page.height - M.bottom;
    let maxBottomY = M.top;
    let overflowed = false;
    const track = (yVal) => {
      if (yVal > maxBottomY) maxBottomY = yVal;
      if (maxBottomY > bottomLimit) overflowed = true;
    };

    const INK = "#111827", SUBTLE = "#1F2937", MUTED = "#4B5563", ACCENT = "#1F3A5F";
    const font = (f, size, color) => doc.font(f).fontSize(size).fillColor(color);
    const textH = (t, width, opts = {}) => doc.heightOfString(safe(t), { width, ...opts });
    const gap = (pts) => { doc.y += pts; };

    const blocks = toBlocks(p);

    // ---- inline text with links ------------------------------------------
    // PDFKit's `continued` text does not report where each chunk landed, which
    // is why arrows used to end up at the line start. Linked text is therefore
    // laid out here: words are wrapped by measured width, every piece is drawn
    // at an explicit x/y, and each link's clickable rectangle is computed from
    // those same coordinates, so label, arrow and annotation cannot drift apart.
    const ARROW_GAP = 0.13; // fractions of the font size
    const ARROW_SIZE = 0.56;
    const resolveSpans = (text, links) => {
      const spans = [];
      for (const l of links || []) {
        if (!isHref(l?.href)) continue;
        // The destination is chosen by the leaf that owns it; here we only find
        // where its label sits inside that leaf's own text.
        const m = locateLabel(text, l.label)[Number.isInteger(l.occurrence) ? l.occurrence : 0];
        if (m) spans.push({ start: m.start, end: m.end, label: m.text, href: l.href, arrow: true });
      }
      // A visible URL already is its own destination.
      for (const m of String(text).matchAll(/https?:\/\/[^\s|,;]+/ig)) spans.push({ start: m.index, end: m.index + m[0].length, label: m[0], href: m[0], arrow: false });
      spans.sort((a, b) => a.start - b.start || b.end - a.end);
      const out = [];
      let end = -1;
      for (const sp of spans) { if (sp.start >= end) { out.push(sp); end = sp.end; } }
      return out;
    };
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
      for (const sp of spans) { plain(text.slice(pos, sp.start)); cur.push({ text: sp.label, link: sp }); pos = sp.end; }
      plain(text.slice(pos));
      flush();
      return atoms;
    };
    const makeMeasure = (plainFont, size) => {
      const wOf = (str, f) => { doc.font(f).fontSize(size); return doc.widthOfString(safe(str)); };
      const piece = (pc) => (pc.link
        ? wOf(pc.text, "Helvetica-Bold") + (pc.link.arrow ? size * (ARROW_GAP + ARROW_SIZE) : 0)
        : wOf(pc.text, plainFont));
      return { piece, atom: (a) => a.reduce((sum, pc) => sum + piece(pc), 0), space: wOf(" ", plainFont) };
    };
    const layoutLines = (atoms, m, width) => {
      const lines = [];
      let line = { atoms: [], w: 0 };
      for (const a of atoms) {
        const aw = m.atom(a);
        const add = line.atoms.length ? m.space + aw : aw;
        if (line.atoms.length && line.w + add > width + 0.01) { lines.push(line); line = { atoms: [a], w: aw }; }
        else { line.atoms.push(a); line.w += add; }
      }
      if (line.atoms.length) lines.push(line);
      return lines;
    };
    /** Natural (unwrapped) width of `text` with its links, for fit decisions. */
    const inlineWidth = (text, links, plainFont, size) => {
      const m = makeMeasure(plainFont, size);
      return layoutLines(toAtoms(text, resolveSpans(text, links)), m, Infinity).reduce((mx, l) => Math.max(mx, l.w), 0);
    };
    const drawArrow = (x, baseY, size, color) => {
      const s = size * ARROW_SIZE;
      const x0 = x + 0.3, y0 = baseY - 0.4;
      doc.save().lineWidth(Math.max(0.7, size * 0.085)).lineCap("round").lineJoin("round").strokeColor(color)
        .moveTo(x0, y0).lineTo(x0 + s - 0.6, y0 - s + 0.6).stroke()
        .moveTo(x0 + s * 0.12, y0 - s + 0.6).lineTo(x0 + s - 0.6, y0 - s + 0.6).lineTo(x0 + s - 0.6, y0 - s * 0.12).stroke()
        .restore();
    };
    /** Draws text containing links at explicit coordinates; returns the height used. */
    const writeLinkedText = (text, x, y, width, { plainFont, plainSize, plainColor, lineGap = 0, align = "left" }, links) => {
      const spans = resolveSpans(text, links);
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
      doc.font("Helvetica-Bold").fontSize(plainSize);
      const ascent = (doc._font.ascender / 1000) * plainSize;
      lines.forEach((line, li) => {
        const ly = y + li * (lineH + lineGap);
        const extra = align === "justify" && li < lines.length - 1 && line.atoms.length > 1 ? Math.max(0, (width - line.w) / (line.atoms.length - 1)) : 0;
        let cx = x;
        let run = null; // consecutive plain text is emitted as ONE string so ATS extraction keeps normal spacing
        const flushRun = () => {
          if (!run) return;
          font(plainFont, plainSize, plainColor);
          const spaces = (run.text.match(/ /g) || []).length;
          doc.text(safe(run.text), run.x, ly, { lineBreak: false, wordSpacing: extra });
          cx = run.x + doc.widthOfString(safe(run.text)) + extra * spaces;
          run = null;
        };
        line.atoms.forEach((atom, ai) => {
          if (ai) { // inter-atom space
            if (run) run.text += " "; else cx += m.space + extra;
          }
          for (const pc of atom) {
            if (!pc.link) { if (!run) run = { x: cx, text: "" }; run.text += pc.text; continue; }
            flushRun();
            font("Helvetica-Bold", plainSize, LINK_BLUE);
            const labelW = doc.widthOfString(safe(pc.text));
            doc.text(safe(pc.text), cx, ly, { lineBreak: false });
            let endX = cx + labelW;
            if (pc.link.arrow) {
              drawArrow(endX + plainSize * ARROW_GAP, ly + ascent, plainSize, LINK_BLUE);
              endX += plainSize * (ARROW_GAP + ARROW_SIZE);
            }
            // One rectangle per link, covering exactly label + its own arrow.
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
    let afterEntry = false;
    let hasPrintedHeading = false;

    blocks.forEach((b) => {
      switch (b.type) {
        case "name": {
          font("Helvetica-Bold", T.name, INK);
          const h = textH(b.text, W, { lineGap: 0 });
          const startY = doc.y;
          doc.text(safe(b.text), M.left, startY, { width: W, align: "center", lineGap: 0 });
          track(startY + h);
          doc.y = startY + h + 1.5;
          break;
        }
        case "subtitle": {
          font("Helvetica-Bold", T.subtitle, SUBTLE);
          const h = textH(b.text, W, { lineGap: 0.5 });
          const startY = doc.y;
          doc.text(safe(b.text), M.left, startY, { width: W, align: "center", lineGap: 0.5 });
          track(startY + h);
          doc.y = startY + h + 1.5;
          break;
        }
        case "contact": {
          // Contact text stays real, selectable text. Icons are vector artwork
          // (contactIcons.js) drawn beside it and never replace it. Each linked
          // item gets one rectangle covering its icon and its own text.
          const size = T.contact;
          const iconSize = size * 0.86;
          const iconGap = 3;
          const SEP = "  |  ";
          const items = (b.items || String(b.text).split(" | ").map((text) => ({ text, type: "text" })))
            .map((item) => ({ item, icon: iconTypeFor(item), uri: toUri(item) }));
          font("Helvetica", size, MUTED);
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
              if (i) { font("Helvetica", size, MUTED); doc.text(SEP, x, startY, { lineBreak: false }); x += sepW; }
              const x0 = x;
              const color = e.uri ? LINK_BLUE : MUTED;
              if (e.icon) {
                // icon sits on the text baseline and spans roughly cap height
                drawContactIcon(doc, e.icon, x, startY + ascent - iconSize + 0.2, iconSize, color);
                x += iconSize + iconGap;
              }
              font("Helvetica", size, color);
              const tw = doc.widthOfString(safe(e.item.text));
              doc.text(safe(e.item.text), x, startY, { lineBreak: false });
              x += tw;
              if (e.uri) doc.link(x0, startY, x - x0, lineH, e.uri);
            });
            track(startY + lineH);
            doc.y = startY + lineH + 1.5;
          }
          break;
        }
        case "heading": {
          afterEntry = false;
          gap(hasPrintedHeading ? T.secGap : Math.max(4, T.secGap * 0.7));
          hasPrintedHeading = true;
          font("Helvetica-Bold", T.heading, ACCENT);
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
          if (afterEntry) gap(T.entryGap);
          else gap(Math.max(0.5, T.entryGap * 0.25));
          afterEntry = true;
          const { left, date, tail } = splitTrailingDate(b.text);
          if (date) {
            font("Helvetica", T.date, MUTED);
            const dateW = doc.widthOfString(safe(date)) + 1;
            const dateLineH = doc.currentLineHeight(false);
            if (dateW < W * 0.45) {
              const leftW = W - dateW - 6;
              const measureLeftW = (sz) => inlineWidth(left, b.links, "Helvetica-Bold", sz);
              const minReadable = 9.0;
              const entrySize = measureLeftW(T.entry) <= leftW ? T.entry : measureLeftW(minReadable) <= leftW ? minReadable : T.entry;
              const y = doc.y;
              font("Helvetica-Bold", entrySize, INK);
              const entryLineH = doc.currentLineHeight(false);
              writeLinkedText(left, M.left, y, leftW, { plainFont: "Helvetica-Bold", plainSize: entrySize, plainColor: INK, lineGap: 0.4 }, b.links);
              const leftEndY = Math.max(doc.y, y + entryLineH);
              const dateY = y + Math.max(0, (entrySize - T.date) * 0.75);
              font("Helvetica", T.date, MUTED);
              doc.text(safe(date), M.left + W - dateW, dateY, { lineBreak: false });
              const endY = Math.max(leftEndY, dateY + dateLineH);
              track(endY);
              doc.y = endY;
            } else {
              font("Helvetica-Bold", T.entry, INK);
              const y = doc.y;
              writeLinkedText(b.text, M.left, y, W, { plainFont: "Helvetica-Bold", plainSize: T.entry, plainColor: INK, lineGap: 0.4 }, b.links);
              track(doc.y);
            }
          } else {
            const y = doc.y;
            font("Helvetica-Bold", T.entry, INK);
            writeLinkedText(b.text, M.left, y, W, { plainFont: "Helvetica-Bold", plainSize: T.entry, plainColor: INK, lineGap: 0.4 }, b.links);
            const usedH = Math.max(doc.y - y, doc.currentLineHeight(false));
            track(y + usedH);
            doc.y = y + usedH;
          }
          gap(0.8);
          break;
        }
        case "bullet": {
          const indent = T.indent;
          font("Helvetica", T.body, INK);
          const h = textH(b.text, W - indent, { lineGap: T.lead });
          const y = doc.y;
          doc.text("•", M.left + 2, y, { lineBreak: false });
          // PDFKit justifies wrapped narrative lines but leaves the final line
          // natural-width, avoiding the stretched-short-line look common in
          // overformatted resumes. The bullet marker itself stays left aligned.
          writeLinkedText(b.text, M.left + indent, y, W - indent, { plainFont: "Helvetica", plainSize: T.body, plainColor: INK, lineGap: T.lead, align: "justify" }, b.links);
          track(y + h);
          doc.y = y + h + T.bulletGap;
          break;
        }
        case "gap":
          gap(T.entryGap * 0.5);
          break;
        default: {
          const m = !afterEntry && b.text.match(/^([^:]{2,35}):\s+(.+)$/);
          if (m) {
            const y = doc.y;
            font("Helvetica-Bold", T.body, INK);
            doc.text(safe(`${m[1]}: `), M.left, y, { width: W, continued: true, lineGap: T.lead });
            font("Helvetica", T.body, INK);
            doc.text(safe(m[2]), { lineGap: T.lead });
            const usedH = Math.max(doc.y - y, doc.currentLineHeight(false));
            track(y + usedH);
            doc.y = y + usedH + T.bulletGap;
          } else {
            font(afterEntry ? "Helvetica-Oblique" : "Helvetica", afterEntry ? T.sub : T.body, afterEntry ? MUTED : INK);
            const h = textH(b.text, W, { lineGap: T.lead });
            const y = doc.y;
            // Summary and free-form narrative sections benefit from a balanced
            // right edge. Entry tech lines remain left aligned and muted.
            const align = afterEntry ? "left" : "justify";
            writeLinkedText(b.text, M.left, y, W, { plainFont: afterEntry ? "Helvetica-Oblique" : "Helvetica", plainSize: afterEntry ? T.sub : T.body, plainColor: afterEntry ? MUTED : INK, lineGap: T.lead, align }, b.links);
            track(y + h);
            doc.y = y + h + T.bulletGap;
          }
        }
      }
    });
    doc.end();
  });
}

async function toPdf(profile) {
  // Profiles saved before links were bound to their leaves only hold the flat
  // upload annotations; bind them once, by identity, before rendering.
  const p = ensureLinksBound(profile);
  for (const preset of PDF_PRESETS) {
    const r = await renderPdf(p, preset);
    if (r.pages === 1 && !r.overflowed) return r.buffer;
  }
  // Never mutate or remove supplied resume content just to satisfy a page
  // target. A two-page PDF with hidden omissions is worse than a clear export
  // error the applicant can act on.
  throw new ResumeLayoutError();
}

async function exportProfile(profile, format, opts = {}) {
  const f = EXPORT_FORMATS[format];
  if (!f) throw Object.assign(new Error(`Unsupported export format: ${format}`), { status: 400 });
  let body;
  if (format === "txt") body = Buffer.from(toText(profile), "utf8");
  else if (format === "md") body = Buffer.from(toMarkdown(profile), "utf8");
  else if (format === "html") body = Buffer.from(toHtml(profile, opts), "utf8");
  else if (format === "docx") body = await toDocx(profile);
  else body = await toPdf(profile);
  return { buffer: body, mime: f.mime, ext: f.ext };
}

module.exports = { ResumeLayoutError, splitTrailingDate, toBlocks, toText, toMarkdown, toHtml, exportProfile, EXPORT_FORMATS };
